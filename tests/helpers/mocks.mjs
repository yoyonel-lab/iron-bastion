export function createDomMock({ coarse = false, search = '' } = {}) {
  const nodes = new Map();
  const winListeners = new Map();

  const makeEl = (tag = 'div') => {
    const classes = new Set();
    const listeners = new Map();
    return {
      tagName: tag,
      textContent: '',
      value: '0',
      width: 64,
      height: 64,
      dataset: {},
      style: {
        opacity: '0',
        width: '0%',
        background: '',
        left: '0px',
        top: '0px',
        setProperty(k, v) {
          this[k] = v;
        },
      },
      setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 64, width: 640, height: 300 }),
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) =>
          force === undefined
            ? classes.has(c)
              ? classes.delete(c)
              : classes.add(c)
            : force
              ? classes.add(c)
              : classes.delete(c),
        contains: (c) => classes.has(c),
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (ev) => {
        const list = listeners.get(ev.type) || [];
        for (const fn of list) fn(ev);
      },
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        fillRect() {},
        strokeRect() {},
        clearRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        fillText() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
      }),
      focus() {
        globalThis.document.activeElement = this;
      },
      blur() {},
    };
  };

  const presetBtns = ['ULTRA', 'HIGH', 'BALANCED', 'PERFORMANCE'].map((p) => {
    const el = makeEl('button');
    el.dataset.preset = p;
    return el;
  });

  const body = makeEl('body');
  const docListeners = new Map();
  globalThis.document = {
    body,
    activeElement: body,
    documentElement: makeEl('html'),
    visibilityState: 'visible',
    fullscreenElement: null,
    getElementById: (id) => {
      if (!nodes.has(id)) nodes.set(id, makeEl());
      return nodes.get(id);
    },
    querySelectorAll: (sel) => (sel === '.preset-btn' ? presetBtns : []),
    createElement: (tag) => makeEl(tag),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => {
      const list = docListeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    },
  };

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { hash: '', search },
    document: globalThis.document,
    matchMedia: (q) => ({ matches: coarse && q.includes('coarse') }),
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => {
      const list = winListeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    },
  };

  return { nodes, presetBtns, makeEl };
}

export function createAudioContextMock() {
  const makeParam = (init = 0) => ({
    value: init,
    cancelScheduledValues() {},
    setValueAtTime(v) {
      this.value = v;
    },
    linearRampToValueAtTime(v) {
      this.value = v;
    },
    exponentialRampToValueAtTime(v) {
      this.value = v;
    },
    setTargetAtTime(v) {
      this.value = v;
    },
  });
  const makeNode = (extra = {}) => ({
    channelCount: 2,
    channelCountMode: 'max',
    channelInterpretation: 'speakers',
    connect() {
      return this;
    },
    disconnect() {},
    start() {},
    stop() {},
    ...extra,
  });

  return class MockAudioContext {
    constructor(opts = {}) {
      this.options = opts;
      this.currentTime = 1.0;
      this.sampleRate = 48000;
      this.state = 'running';
      this.destination = makeNode();
    }
    resume() {
      return Promise.resolve();
    }
    createGain() {
      return makeNode({ gain: makeParam(1) });
    }
    createDynamicsCompressor() {
      return makeNode({
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
      });
    }
    createWaveShaper() {
      return makeNode({ curve: null });
    }
    createBiquadFilter() {
      return makeNode({ type: 'lowpass', frequency: makeParam(1000), Q: makeParam(1), gain: makeParam(0) });
    }
    createOscillator() {
      return makeNode({ type: 'sine', frequency: makeParam(440), detune: makeParam(0), setPeriodicWave() {} });
    }
    createPeriodicWave() {
      return {};
    }
    createBuffer(channels, len, sr) {
      const chans = Array.from({ length: channels }, () => new Float32Array(len));
      return {
        length: len,
        numberOfChannels: channels,
        sampleRate: sr || this.sampleRate,
        getChannelData: (c) => chans[c],
      };
    }
    createBufferSource() {
      return makeNode({ buffer: null, loop: false });
    }
    createConvolver() {
      return makeNode({ buffer: null });
    }
    createDelay() {
      return makeNode({ delayTime: makeParam(0.1) });
    }
    createChannelMerger() {
      return makeNode();
    }
    createStereoPanner() {
      return makeNode({ pan: makeParam(0) });
    }
  };
}

/** Runs `fn` with a deterministic mulberry32 PRNG on `Math.random`, restoring the original afterwards. */
export function withSeededRandom(seed, fn) {
  const origRandom = Math.random;
  let s = seed >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  try {
    return fn();
  } finally {
    Math.random = origRandom;
  }
}
