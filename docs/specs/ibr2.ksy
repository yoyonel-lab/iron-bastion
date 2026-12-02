meta:
  id: ibr2
  title: Iron Bastion Replay v2 (IBR2)
  application: Iron Bastion WebGL2 Rail-Shooter
  file-extension: ibr2
  endian: le
  ks-version: '0.10'
  license: MIT

doc: |
  Compact deterministic 60 Hz input-stream binary replay format for Iron Bastion.

  Wire Transport (Outer Container):
    Files saved with the `.ibr2` extension MAY be wrapped in standard RFC 1952
    gzip compression (auto-detected by magic bytes `0x1f 0x8b`). Decompress first
    before parsing with this Kaitai definition:
      `gunzip -c iron-bastion-run.ibr2 > iron-bastion-run.raw.ibr2`

  Integrity & Safety Limits (normative, enforced by `src/core/replayFormat.js`):
    - Fixed header size: 32 bytes (`IBR2_HEADER_BYTES = 32`)
    - Uncompressed payload stride: 8 bytes/tick (`IBR2_BYTES_PER_TICK = 8`)
    - Maximum UTF-8 metadata size: 16,384 bytes (`IBR2_MAX_META_BYTES = 16384`)
    - Maximum ticks: 432,000 ticks (2 hours @ 60 Hz, `IBR2_MAX_TICKS = 432000`)
    - Anti-zip-bomb decompressed cap: 16 MiB (`IBR2_MAX_DECOMPRESSED_BYTES = 16777216`)
    - `header.payload_crc32` = IEEE 802.3 CRC32 (poly 0xEDB88320) over bytes `[32 .. EOF]`
      (i.e. `meta_json` + `columns`).

  Quantization & Reconstruction:
    - `sx`, `sy`: bipolar axis in `[-1, 1]` quantized to signed `Int16 [-32767, +32767]`,
      delta-encoded modulo `2^16` starting from `prev = 0`, then split into big-endian
      high-byte (`hi`) and low-byte (`lo`) planes for high DEFLATE/gzip compression:
        `diff[i] = (sx_delta_hi[i] << 8) | sx_delta_lo[i]`
        `prev    = (prev + diff[i]) & 0xFFFF`
        `sx_q[i] = sign_extend_16(prev)`
        `steerX  = clamp(sx_q[i], -32767, 32767) / 32767.0`
    - `boost`, `brake`: unipolar trigger in `[0, 1]` quantized to `Uint8 [0, 255]`:
        `value = raw / 255.0`
    - `flags`: 16-bit `live_flag_bits` bitmask split into high/low byte planes (NOT delta-encoded):
        `flags[i] = (flags_hi[i] << 8) | flags_lo[i]`

seq:
  - id: header
    type: ibr2_header
    doc: Fixed 32-byte little-endian file header.
  - id: meta_json
    type: str
    size: header.meta_len
    encoding: UTF-8
    doc: |
      Optional UTF-8 JSON metadata object (0 bytes when `meta_len == 0`, <= 16,384 bytes).
      Validated against `docs/specs/ibr2-meta.schema.json`.
      May contain base64-encoded 192-byte sector checkpoints (`ibr2_sector_checkpoint.ksy`).
  - id: columns
    type: ibr2_soa_columns
    doc: Structure-of-Arrays (SoA) per-tick input columns (8 * total_ticks bytes total).

instances:
  payload_bytes_expected:
    value: header.total_ticks * 8
    doc: Exact byte length of the SoA input columns (`IBR2_BYTES_PER_TICK * total_ticks`).
  file_bytes_expected:
    value: 32 + header.meta_len + header.total_ticks * 8
    doc: Exact expected decompressed file length in bytes (strictly checked by decoder).

types:
  ibr2_header:
    doc: Fixed 32-byte little-endian IBR2 header (`offsets 0..31`).
    seq:
      - id: magic
        contents: "IBR2"
        doc: ASCII magic `"IBR2"` (`0x49 0x42 0x52 0x32`; `0x32524249` as u4le).
      - id: version
        type: u1
        valid: 2
        doc: Format major version (`IBR2_VERSION = 2`).
      - id: header_flags
        type: ibr2_header_flags
        doc: Simulation determinism mode bitmask (offset 5).
      - id: start_level
        type: u1
        enum: start_sector
        valid:
          any-of:
            - start_sector::sector_1_orbital
            - start_sector::sector_2_canyon
            - start_sector::sector_3_amazon
        doc: Starting campaign sector (`1` = S1 Orbital, `2` = S2 Canyon, `3` = S3 Amazon).
      - id: tick_hz
        type: u1
        valid: 60
        doc: Fixed simulation tick rate in Hz (`60` mandatory in Iron Bastion v2).
      - id: seed
        type: u4
        doc: 32-bit unsigned CSPRNG run seed driving deterministic `rng` and `vfxRng`.
      - id: total_ticks
        type: u4
        valid:
          max: 432000
        doc: Total recorded simulation ticks (`0 .. 432000`, i.e. up to 2h @ 60 Hz).
      - id: build_hash
        type: u4
        doc: FNV-1a 32-bit hash of `meta.commitShort` (or `0` if unavailable).
      - id: meta_len
        type: u4
        valid:
          max: 16384
        doc: Exact UTF-8 byte length of `meta_json` (`0 .. 16384`).
      - id: payload_crc32
        type: u4
        doc: IEEE 802.3 CRC32 (poly `0xEDB88320`) computed over bytes `[32 .. EOF]`.
      - id: reserved
        type: u4
        valid: 0
        doc: Reserved for future v2 extensions (must be `0`).

  ibr2_header_flags:
    doc: Bitfield packed in header offset 5 (`IBR2_HEADER_FLAG`).
    meta:
      bit-endian: le
    seq:
      - id: mobile_debris
        type: b1
        doc: "bit 0 (0x01): `1` = mobile debris budget mode, `0` = desktop."
      - id: jump_to_boss
        type: b1
        doc: "bit 1 (0x02): `1` = started directly at sector boss encounter."
      - id: fixed_visual_step
        type: b1
        doc: "bit 2 (0x04): `1` = lock visual update cadence to fixed 60 Hz tick."
      - id: reserved_bits
        type: b5
        doc: "bits 3..7: reserved (must be 0 in v2)."

  ibr2_soa_columns:
    doc: |
      Structure-of-Arrays (SoA) byte-plane columns laid out sequentially for optimal
      DEFLATE/gzip compression (`8 * total_ticks` bytes total).
    seq:
      - id: sx_delta_hi
        size: _root.header.total_ticks
        doc: High byte (`diff >>> 8`) of 16-bit modulo delta-encoded `steerX` Int16 stream.
      - id: sx_delta_lo
        size: _root.header.total_ticks
        doc: Low byte (`diff & 0xFF`) of 16-bit modulo delta-encoded `steerX` Int16 stream.
      - id: sy_delta_hi
        size: _root.header.total_ticks
        doc: High byte (`diff >>> 8`) of 16-bit modulo delta-encoded `steerY` Int16 stream.
      - id: sy_delta_lo
        size: _root.header.total_ticks
        doc: Low byte (`diff & 0xFF`) of 16-bit modulo delta-encoded `steerY` Int16 stream.
      - id: boost
        size: _root.header.total_ticks
        doc: Quantized boost throttle `[0..255]` (`0.0 .. 1.0`) per tick.
      - id: brake
        size: _root.header.total_ticks
        doc: Quantized air-brake throttle `[0..255]` (`0.0 .. 1.0`) per tick.
      - id: flags_hi
        size: _root.header.total_ticks
        doc: High byte (`flags >>> 8`) of 16-bit `LIVE_FLAG` bitmask per tick (raw, non-delta).
      - id: flags_lo
        size: _root.header.total_ticks
        doc: Low byte (`flags & 0xFF`) of 16-bit `LIVE_FLAG` bitmask per tick (raw, non-delta).

enums:
  start_sector:
    1: sector_1_orbital
    2: sector_2_canyon
    3: sector_3_amazon

  header_flag_bits:
    0x01: mobile_debris
    0x02: jump_to_boss
    0x04: fixed_visual_step

  live_flag_bits:
    0x0001: fire
    0x0002: lock
    0x0004: roll_l
    0x0008: roll_r
    0x0010: bomb
    0x0020: auto_fire
    0x0040: skip_transition
    0x0080: bank_l
    0x0100: bank_r
    0x0200: retry_sector
    0x0400: boss_debug_jump
    0x0800: cancel_inputs
