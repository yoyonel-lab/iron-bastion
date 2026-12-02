meta:
  id: ibr2_sector_checkpoint
  title: Iron Bastion Sector-Boundary Mini-Checkpoint (192 B)
  application: Iron Bastion WebGL2 Rail-Shooter
  endian: le
  ks-version: '0.10'
  license: MIT

doc: |
  Fixed-size 192-byte little-endian binary checkpoint captured at sector boundaries
  (S1 -> S2, S2 -> S3) to enable O(1) sector jumps and 12x-300x faster chunked
  seeking with bit-for-bit deterministic parity (`src/core/sectorCheckpoint.js`).

  Storage:
    Encoded as a 256-character standard base64 string inside `IBR2.meta.sectorCheckpoints`
    keyed by sector number (`"2"`, `"3"`).

  Layout Summary (192 bytes exact):
    - `[0..23]`    Header, bitfields, PRNG states & integer carry-overs (24 B)
    - `[24..87]`   Bit-exact IEEE-754 Float64 simulation & kinematics scalars (64 B)
    - `[88..159]`  Float32 gauges/kinematics/timers & BGM crossfade state (72 B)
    - `[160..191]` Ship part HP, runStats counters & millisecond phase timers (32 B)

seq:
  - id: magic_ver
    contents: [0xc1]
    doc: "Offset 0: Checkpoint magic & version (`0xC1` = 'C' checkpoint v1)."
  - id: level
    type: u1
    valid:
      min: 1
      max: 3
    doc: "Offset 1: Active sector index (`1..3`)."
  - id: fsm_state_id
    type: u1
    enum: checkpoint_fsm_state
    valid:
      any-of:
        - checkpoint_fsm_state::stage_intro
        - checkpoint_fsm_state::stage_warp
        - checkpoint_fsm_state::corridor_play
        - checkpoint_fsm_state::boss_combat
    doc: "Offset 2: Index into `CHECKPOINT_FSM_STATES` (`0..3`)."
  - id: bombs
    type: u1
    doc: "Offset 3: Remaining Nova Bombs (`0..255`)."
  - id: weapon_tier
    type: u1
    valid:
      min: 1
      max: 3
    doc: "Offset 4: Laser upgrade tier (`1..3`)."
  - id: flags
    type: checkpoint_flags
    doc: "Offset 5: Packed 8-bit boolean state & BGM flags (`CHECKPOINT_FLAG`)."
  - id: bgm_track_id
    type: u1
    enum: checkpoint_bgm_track
    valid:
      any-of:
        - checkpoint_bgm_track::none
        - checkpoint_bgm_track::phase1
        - checkpoint_bgm_track::boss1
        - checkpoint_bgm_track::level2
        - checkpoint_bgm_track::boss2
        - checkpoint_bgm_track::level3
        - checkpoint_bgm_track::boss3
    doc: "Offset 6: Index into `CHECKPOINT_BGM_TRACKS` (`0..6`)."
  - id: ship_detached_mask
    type: u1
    doc: "Offset 7: 7-bit mask (`& 0x7F`) of detached Arwing parts (`core..wing_tip_r`)."
  - id: tick
    type: u4
    doc: "Offsets 8..11: Simulation tick count at boundary capture."
  - id: score
    type: u4
    doc: "Offsets 12..15: Accumulated player score."
  - id: rng_state
    type: u4
    doc: "Offsets 16..19: Gameplay deterministic Mulberry32/PRNG internal uint32 state."
  - id: vfx_rng_state
    type: u4
    doc: "Offsets 20..23: Cosmetic VFX deterministic PRNG internal uint32 state."

  - id: sim_time
    type: f8
    doc: "Offsets 24..31: Cumulative logical simulation time in seconds (Float64)."
  - id: world_scroll_z
    type: f8
    doc: "Offsets 32..39: Rail corridor longitudinal scroll position Z (Float64)."
  - id: world_speed
    type: f8
    doc: "Offsets 40..47: Current corridor forward speed in world units/s (Float64)."
  - id: ship_pos_x
    type: f8
    doc: "Offsets 48..55: Arwing horizontal position X (Float64)."
  - id: ship_pos_y
    type: f8
    doc: "Offsets 56..63: Arwing vertical position Y (Float64)."
  - id: ship_vel_x
    type: f8
    doc: "Offsets 64..71: Arwing horizontal velocity VX (Float64)."
  - id: ship_vel_y
    type: f8
    doc: "Offsets 72..79: Arwing vertical velocity VY (Float64)."
  - id: bgm_track_start_sim_time
    type: f8
    doc: "Offsets 80..87: Logical `simTime` when current BGM track started (Float64)."

  - id: shield
    type: f4
    doc: "Offsets 88..91: Current Arwing shield gauge (`0..100`, Float32)."
  - id: boost
    type: f4
    doc: "Offsets 92..95: Current boost/brake thruster gauge (`0..100`, Float32)."
  - id: biome_mix
    type: f4
    doc: "Offsets 96..99: S1->S2 biome blend factor `[0, 1]` (Float32)."
  - id: jungle_mix
    type: f4
    doc: "Offsets 100..103: S2->S3 jungle biome blend factor `[0, 1]` (Float32)."
  - id: pitch
    type: f4
    doc: "Offsets 104..107: Arwing pitch angle in radians (Float32)."
  - id: pitch_vel
    type: f4
    doc: "Offsets 108..111: Arwing pitch angular velocity rad/s (Float32)."
  - id: yaw
    type: f4
    doc: "Offsets 112..115: Arwing yaw angle in radians (Float32)."
  - id: yaw_vel
    type: f4
    doc: "Offsets 116..119: Arwing yaw angular velocity rad/s (Float32)."
  - id: bank
    type: f4
    doc: "Offsets 120..123: Arwing bank/roll tilt angle in radians (Float32)."
  - id: bank_vel
    type: f4
    doc: "Offsets 124..127: Arwing bank angular velocity rad/s (Float32)."
  - id: roll_angle
    type: f4
    doc: "Offsets 128..131: Active barrel-roll rotation angle in radians (Float32)."
  - id: roll_timer
    type: f4
    doc: "Offsets 132..135: Remaining barrel-roll duration in seconds (Float32)."
  - id: roll_cooldown
    type: f4
    doc: "Offsets 136..139: Remaining barrel-roll cooldown in seconds (Float32)."
  - id: fire_cooldown
    type: f4
    doc: "Offsets 140..143: Remaining primary laser cooldown in seconds (Float32)."
  - id: trauma
    type: f4
    doc: "Offsets 144..147: Camera shake trauma scalar `[0, 1]` (Float32)."
  - id: trauma_time
    type: f4
    doc: "Offsets 148..151: Camera shake noise phase clock in seconds (Float32)."
  - id: bgm_xfade_rem_sec
    type: f4
    doc: "Offsets 152..155: Remaining BGM crossfade duration in seconds (Float32)."
  - id: bgm_xfade_dur_ms
    type: u4
    doc: "Offsets 156..159: Total BGM crossfade duration in milliseconds (`Uint32 LE`, decoded as `/ 1000`)."

  - id: ship_part_hp
    type: u1
    repeat: expr
    repeat-expr: 7
    doc: "Offsets 160..166: Per-part Arwing HP `[core, inner_l, inner_r, outer_l, outer_r, tip_l, tip_r]`."
  - id: min_shield
    type: u1
    doc: "Offset 167: Lowest shield recorded during run (`runStats.minShield`)."
  - id: enemies_spawned
    type: u2
    doc: "Offsets 168..169: Total enemies spawned (`runStats.enemiesSpawned`)."
  - id: enemies_killed
    type: u2
    doc: "Offsets 170..171: Total enemies destroyed (`runStats.enemiesKilled`)."
  - id: rings_spawned
    type: u2
    doc: "Offsets 172..173: Total boost/shield rings spawned (`runStats.ringsSpawned`)."
  - id: rings_collected
    type: u2
    doc: "Offsets 174..175: Total rings collected (`runStats.ringsCollected`)."
  - id: barbettes_destroyed
    type: u1
    doc: "Offset 176: Boss barbettes destroyed (`runStats.barbettesDestroyed`)."
  - id: gens_destroyed
    type: u1
    doc: "Offset 177: Boss shield generators destroyed (`runStats.gensDestroyed`)."
  - id: bosses_defeated
    type: u1
    doc: "Offset 178: Bosses defeated (`runStats.bossesDefeated`)."
  - id: bombs_used
    type: u1
    doc: "Offset 179: Nova Bombs expended (`runStats.bombsUsed`)."
  - id: deaths
    type: u1
    doc: "Offset 180: Player deaths count (`runStats.deaths`)."
  - id: damage_vfx_timer_ticks
    type: u1
    doc: "Offset 181: Remaining damage VFX flash quantized at 60 Hz (`Math.round(sec * 60)`, decoded `/ 60`)."
  - id: roll_duration_ms
    type: u2
    doc: "Offsets 182..183: Barrel-roll total duration in ms (decoded `/ 1000`)."
  - id: roll_buffer_timer_ms
    type: u2
    doc: "Offsets 184..185: Double-tap roll input buffer timer in ms (decoded `/ 1000`)."
  - id: fire_hold_time_ms
    type: u2
    doc: "Offsets 186..187: Primary fire hold duration in ms (decoded `/ 1000`)."
  - id: rmb_hold_time_ms
    type: u2
    doc: "Offsets 188..189: Charge-shot / lock hold duration in ms (decoded `/ 1000`)."
  - id: phase_invuln_ms
    type: u2
    doc: "Offsets 190..191: Post-hit / phase invulnerability timer in ms (decoded `/ 1000`)."

types:
  checkpoint_flags:
    doc: 8-bit boolean carry-over bitmask at offset 5 (`CHECKPOINT_FLAG`).
    meta:
      bit-endian: le
    seq:
      - id: was_boosting
        type: b1
        doc: "bit 0 (0x01): Thruster boost was active on previous tick."
      - id: was_braking
        type: b1
        doc: "bit 1 (0x02): Air-brake was active on previous tick."
      - id: rmb_held
        type: b1
        doc: "bit 2 (0x04): Lock / charge button currently held."
      - id: replay_prev_lock
        type: b1
        doc: "bit 3 (0x08): Previous tick lock state for rising/falling edge release."
      - id: roll_dir_pos
        type: b1
        doc: "bit 4 (0x10): `1` => `rollDir = +1`, `0` => `rollDir = -1`."
      - id: roll_buf_dir_pos
        type: b1
        doc: "bit 5 (0x20): `1` => `rollBufferDir = +1`, `0` => `rollBufferDir = -1`."
      - id: bgm_playing
        type: b1
        doc: "bit 6 (0x40): Logical BGM sequencer is playing."
      - id: bgm_is_boss
        type: b1
        doc: "bit 7 (0x80): Current logical BGM is a boss encounter track."

enums:
  checkpoint_fsm_state:
    0: stage_intro
    1: stage_warp
    2: corridor_play
    3: boss_combat

  checkpoint_bgm_track:
    0: none
    1: phase1
    2: boss1
    3: level2
    4: boss2
    5: level3
    6: boss3

  checkpoint_flag_bits:
    0x01: was_boosting
    0x02: was_braking
    0x04: rmb_held
    0x08: replay_prev_lock
    0x10: roll_dir_pos
    0x20: roll_buf_dir_pos
    0x40: bgm_playing
    0x80: bgm_is_boss
