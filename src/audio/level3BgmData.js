// Donkey Kong Country SNES-inspired Sector 03 (Guiana Amazon & Mecha-Boa Boss) BGM scores
const PPQ = 120;
const BAR_TICKS = PPQ * 4;
const BARS = 16;
const TOTAL_TICKS = BARS * BAR_TICKS;

function buildTrackEvents(barFn) {
  const events = [];
  for (let b = 0; b < BARS; b++) {
    barFn(b, b * BAR_TICKS, events);
  }
  events.sort((a, b) => a[0] - b[0]);
  return events;
}

// Level 3: E Dorian dreamy jungle groove ("Jungle Hijinxs / Forest Interlude" vibe)
const L3_PROGRESSION = [
  { root: 40, pad: [64, 67, 74] }, // Em7
  { root: 40, pad: [67, 71, 78] }, // Em9
  { root: 45, pad: [67, 72, 76] }, // Am7/A
  { root: 47, pad: [66, 71, 74] }, // Bm7
  { root: 40, pad: [64, 67, 74] }, // Em7
  { root: 43, pad: [67, 71, 78] }, // Gmaj7
  { root: 48, pad: [67, 72, 76] }, // Cmaj7
  { root: 50, pad: [69, 74, 78] }, // D6
  { root: 45, pad: [64, 69, 72] }, // Am7
  { root: 47, pad: [66, 71, 74] }, // Bm7
  { root: 48, pad: [67, 71, 76] }, // Cmaj7
  { root: 50, pad: [66, 71, 76] }, // D6/9
  { root: 40, pad: [64, 67, 78] }, // Em9
  { root: 43, pad: [67, 71, 74] }, // G6
  { root: 45, pad: [64, 69, 76] }, // Am9
  { root: 47, pad: [66, 69, 74] }, // Bm7b5/D
];

const L3_FLUTE_BARS = [
  [],
  [
    [0, 76, 170, 96],
    [180, 79, 90, 92],
    [270, 83, 180, 102],
  ],
  [
    [0, 81, 140, 98],
    [180, 79, 90, 92],
    [300, 76, 160, 94],
  ],
  [
    [0, 74, 150, 92],
    [180, 78, 120, 96],
    [330, 76, 130, 90],
  ],
  [
    [0, 79, 170, 98],
    [180, 83, 90, 104],
    [270, 86, 180, 108],
  ],
  [
    [0, 83, 140, 100],
    [180, 81, 110, 96],
    [300, 79, 150, 94],
  ],
  [
    [0, 76, 170, 98],
    [180, 79, 90, 94],
    [300, 81, 150, 98],
  ],
  [
    [0, 78, 220, 96],
    [240, 81, 210, 100],
  ],
];

const L3_MARIMBA_PAT_A = [
  [0, 0, 50, 96],
  [90, 3, 48, 86],
  [150, 5, 48, 92],
  [210, 7, 55, 98],
  [270, 5, 48, 88],
  [330, 3, 48, 84],
  [390, 10, 52, 94],
];

const L3_MARIMBA_PAT_B = [
  [0, 12, 52, 98],
  [60, 10, 48, 88],
  [150, 7, 50, 94],
  [210, 5, 48, 86],
  [270, 3, 48, 90],
  [330, 7, 48, 94],
  [420, 5, 48, 84],
];

const L3_TRACKS = [
  {
    name: 'M1 Rainforest Pad',
    kind: 'dkc_pad',
    pan: 0.12,
    events: buildTrackEvents((b, t0, ev) => {
      const { pad } = L3_PROGRESSION[b];
      for (const note of pad) {
        ev.push([t0, note, 450, 78]);
      }
    }),
  },
  {
    name: 'DKC Wood Marimba',
    kind: 'marimba',
    pan: -0.36,
    events: buildTrackEvents((b, t0, ev) => {
      const root = L3_PROGRESSION[b].root + 24;
      const pat = b % 2 === 0 ? L3_MARIMBA_PAT_A : L3_MARIMBA_PAT_B;
      for (const [off, deg, dur, vel] of pat) {
        ev.push([t0 + off, root + deg, dur, vel]);
      }
    }),
  },
  {
    name: 'Amazon Pan Flute',
    kind: 'pan_flute',
    pan: 0.24,
    events: buildTrackEvents((b, t0, ev) => {
      const phrase = L3_FLUTE_BARS[b % L3_FLUTE_BARS.length];
      const lift = b >= 8 ? 5 : 0;
      for (const [off, note, dur, vel] of phrase) {
        ev.push([t0 + off, note + lift, dur, vel]);
      }
    }),
  },
  {
    name: 'Jungle Fretless Bass',
    kind: 'bass',
    pan: 0,
    events: buildTrackEvents((b, t0, ev) => {
      const r = L3_PROGRESSION[b].root - 12;
      const hits = [
        [0, 0, 70, 106],
        [90, 12, 48, 90],
        [180, 7, 56, 98],
        [240, 0, 68, 104],
        [330, 10, 48, 92],
        [420, 7, 45, 96],
      ];
      for (const [off, deg, dur, vel] of hits) {
        ev.push([t0 + off, r + deg, dur, vel]);
      }
    }),
  },
  {
    name: 'Tribal Bongo High',
    kind: 'bongo_hi',
    pan: 0.44,
    events: buildTrackEvents((b, t0, ev) => {
      const hits = [
        [60, 64, 40, 88],
        [120, 67, 40, 76],
        [210, 69, 42, 94],
        [300, 67, 40, 82],
        [360, 64, 40, 88],
        [450, 71, 35, b % 2 === 1 ? 102 : 78],
      ];
      for (const [off, note, dur, vel] of hits) {
        ev.push([t0 + off, note, dur, vel]);
      }
    }),
  },
  {
    name: 'Tribal Conga Low',
    kind: 'bongo_lo',
    pan: -0.44,
    events: buildTrackEvents((b, t0, ev) => {
      const accent = b % 4 === 3;
      ev.push([t0, 50, 60, 108], [t0 + 180, 47, 55, 94], [t0 + 270, 52, 55, 98], [t0 + 390, 47, 50, 92]);
      if (accent) ev.push([t0 + 420, 52, 45, 106]);
    }),
  },
  {
    name: 'Cabasa Shaker',
    kind: 'shaker',
    pan: -0.18,
    events: buildTrackEvents((_b, t0, ev) => {
      for (let i = 0; i < 8; i++) {
        ev.push([t0 + i * 60, 72, 30, i % 2 === 0 ? 84 : 58]);
      }
    }),
  },
];

export const LEVEL3_BGM_SCORE = {
  ppq: PPQ,
  bpm: 116,
  totalTicks: TOTAL_TICKS,
  totalNotes: L3_TRACKS.reduce((s, t) => s + t.events.length, 0),
  tracks: L3_TRACKS,
};

// Boss 3: D minor / chromatic DKC Boss intensity ("Gang-Plank Galleon / Fear Factory")
const B3_ROOTS = [38, 38, 39, 38, 41, 39, 38, 37, 38, 43, 41, 39, 38, 41, 37, 38];
const B3_FLUTE_HOOK = [
  [0, 74, 80, 110],
  [90, 77, 80, 106],
  [180, 81, 100, 116],
  [300, 82, 80, 112],
  [390, 79, 75, 108],
];
const B3_BRASS_STABS = [
  [0, 62, 65, 114],
  [180, 65, 65, 112],
  [270, 69, 80, 118],
  [420, 61, 55, 114],
];

const B3_TRACKS = [
  {
    name: 'Boss Horn Stabs',
    kind: 'trumpet',
    pan: -0.26,
    events: buildTrackEvents((b, t0, ev) => {
      const shift = b >= 8 ? 5 : 0;
      for (const [off, note, dur, vel] of B3_BRASS_STABS) {
        ev.push([t0 + off, note + shift, dur, vel]);
      }
    }),
  },
  {
    name: 'Constrictor Marimba',
    kind: 'marimba',
    pan: -0.44,
    events: buildTrackEvents((b, t0, ev) => {
      const r = B3_ROOTS[b] + 24;
      const run = [0, 3, 7, 8, 7, 3, 12, 7];
      for (let i = 0; i < 8; i++) {
        ev.push([t0 + i * 60, r + run[i], 45, i % 2 === 0 ? 106 : 90]);
      }
    }),
  },
  {
    name: 'Venom Pan Flute',
    kind: 'pan_flute',
    pan: 0.28,
    events: buildTrackEvents((b, t0, ev) => {
      const shift = b % 4 >= 2 ? 3 : 0;
      for (const [off, note, dur, vel] of B3_FLUTE_HOOK) {
        ev.push([t0 + off, note + shift, dur, vel]);
      }
    }),
  },
  {
    name: 'Canopy Boss Strings',
    kind: 'strings',
    pan: 0.48,
    events: buildTrackEvents((b, t0, ev) => {
      const r = B3_ROOTS[b] + 12;
      ev.push([t0, r, 210, 86], [t0, r + 7, 210, 82], [t0 + 240, r + 8, 210, 88], [t0 + 240, r + 12, 210, 84]);
    }),
  },
  {
    name: 'Boa Slap Bass',
    kind: 'bass',
    pan: 0,
    events: buildTrackEvents((b, t0, ev) => {
      const r = B3_ROOTS[b] - 12;
      for (let i = 0; i < 8; i++) {
        const midi = i % 2 === 1 ? r + 12 : i === 6 ? r + 1 : r;
        ev.push([t0 + i * 60, midi, 48, i % 2 === 0 ? 116 : 98]);
      }
    }),
  },
  {
    name: 'Boss Tribal Bongos',
    kind: 'bongo_hi',
    pan: 0.36,
    events: buildTrackEvents((_b, t0, ev) => {
      for (const off of [60, 120, 210, 300, 360, 420, 450]) {
        ev.push([t0 + off, off % 120 === 0 ? 64 : 69, 36, off === 450 ? 108 : 92]);
      }
    }),
  },
  {
    name: 'Thunder Timpani',
    kind: 'timpani',
    pan: -0.14,
    events: buildTrackEvents((b, t0, ev) => {
      const r = B3_ROOTS[b];
      ev.push([t0, r, 100, 118], [t0 + 240, r + 7, 100, 112]);
      if (b % 2 === 1) ev.push([t0 + 360, r + 1, 70, 108], [t0 + 420, r, 55, 114]);
    }),
  },
];

export const BOSS3_BGM_SCORE = {
  ppq: PPQ,
  bpm: 152,
  totalTicks: TOTAL_TICKS,
  totalNotes: B3_TRACKS.reduce((s, t) => s + t.events.length, 0),
  tracks: B3_TRACKS,
};
