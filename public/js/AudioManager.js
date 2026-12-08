const DEFAULTS = { effects: .55, music: .28, effectsMuted: false, musicMuted: false };
const SETTINGS_KEY = 'last-shot.audio';
const BEAT = .235;
const LOOP = [
  [50, 69], [0, 0], [0, 72], [0, 0], [57, 74], [0, 0], [0, 72], [0, 69],
  [48, 67], [0, 0], [0, 69], [0, 0], [55, 72], [0, 0], [0, 69], [0, 0],
  [46, 65], [0, 0], [0, 69], [0, 0], [53, 70], [0, 0], [0, 69], [0, 65],
  [45, 64], [0, 0], [0, 67], [0, 0], [52, 69], [0, 67], [0, 64], [0, 0],
  [50, 74], [0, 0], [0, 77], [0, 0], [57, 76], [0, 74], [0, 69], [0, 0],
  [48, 72], [0, 0], [0, 76], [0, 0], [55, 74], [0, 0], [0, 72], [0, 69],
  [46, 70], [0, 0], [0, 74], [0, 0], [53, 72], [0, 70], [0, 69], [0, 0],
  [45, 67], [0, 0], [0, 69], [0, 0], [52, 64], [0, 0], [0, 0], [0, 0]
];

const hz = (note) => 440 * 2 ** ((note - 69) / 12);

// The audio graph is private. Callers trigger named cues and update the two mix levels.
export class AudioManager {
  #context;
  #effects;
  #music;
  #noiseBuffer;
  #step = 0;
  #nextNote = 0;
  #settings = { ...DEFAULTS };

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
      for (const [name, fallback] of Object.entries(DEFAULTS)) {
        if (typeof saved?.[name] !== typeof fallback) continue;
        this.#settings[name] = typeof fallback === 'number' ? Math.max(0, Math.min(1, saved[name])) : saved[name];
      }
    } catch { /* The current session can still use audio. */ }
  }

  get settings() { return { ...this.#settings }; }

  async unlock() {
    try {
      if (!this.#context) this.#createGraph();
      if (this.#context.state === 'suspended') await this.#context.resume();
    } catch { /* Audio can stay muted on browsers without Web Audio support. */ }
  }

  setOption(name, value) {
    if (!(name in DEFAULTS)) return;
    this.#settings[name] = value;
    this.#updateMix();
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.#settings)); } catch { /* Audio still applies. */ }
  }

  play(cue) {
    if (this.#context?.state !== 'running' || this.#settings.effectsMuted) return;
    const at = this.#context.currentTime;
    const tone = (frequency, to, start, duration, volume, type) => this.#tone(this.#effects, frequency, to, at + start, duration, volume, type);
    const noise = (filter, frequency, start, duration, volume) => this.#noise(this.#effects, filter, frequency, at + start, duration, volume);
    switch (cue) {
      case 'shoot':
        noise('lowpass', 2500, 0, .15, .35);
        tone(210, 45, 0, .18, .25, 'triangle');
        break;
      case 'impact':
        noise('bandpass', 980, 0, .065, .23);
        tone(175, 63, 0, .15, .21, 'triangle');
        break;
      case 'block':
        noise('bandpass', 820, 0, .15, .17);
        tone(240, 192, 0, .12, .11, 'triangle');
        break;
      case 'cover':
        noise('lowpass', 650, 0, .09, .14);
        tone(150, 98, 0, .11, .09, 'triangle');
        break;
      case 'break':
        noise('bandpass', 1250, 0, .19, .28);
        noise('highpass', 1600, .07, .13, .14);
        break;
      case 'drink':
        tone(200, 405, 0, .095, .14, 'sine');
        tone(245, 470, .12, .11, .13, 'sine');
        break;
      case 'heal':
        [65, 72, 77].forEach((note, index) => tone(hz(note), hz(note), index * .07, .25, .085, 'sine'));
        break;
      case 'tick':
        tone(880, 590, 0, .055, .11, 'square');
        break;
      case 'bell':
        tone(588, 584, 0, .6, .13, 'sine');
        tone(878, 871, 0, .45, .1, 'triangle');
        break;
      case 'answer-reveal':
        tone(392, 390, 0, .105, .12, 'triangle');
        tone(587, 587, .045, .155, .086, 'sine');
        break;
      case 'answer-windup':
        [0, .19, .34, .46, .56, .64, .71].forEach((start, index) => {
          const pitch = 210 + index * 52;
          tone(pitch, pitch + 30, start, .11, .047 + index * .007, 'triangle');
          noise('bandpass', 1100 + index * 105, start, .06, .052);
        });
        break;
      case 'elimination':
        [62, 57, 50].forEach((note, index) => tone(hz(note), hz(note) * .92, index * .11, .27, .12, 'triangle'));
        break;
      case 'victory':
        [62, 66, 69, 74, 78, 81].forEach((note, index) => tone(hz(note), hz(note), index * .125, .42, .105, 'triangle'));
        break;
      case 'button':
        tone(475, 655, 0, .065, .095, 'triangle');
        break;
    }
  }

  #createGraph() {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.#context = new Context();
    const limiter = this.#context.createDynamicsCompressor();
    limiter.connect(this.#context.destination);
    this.#effects = this.#context.createGain();
    this.#music = this.#context.createGain();
    this.#effects.connect(limiter);
    this.#music.connect(limiter);
    this.#noiseBuffer = this.#context.createBuffer(1, Math.ceil(this.#context.sampleRate * .35), this.#context.sampleRate);
    const wave = this.#noiseBuffer.getChannelData(0);
    for (let i = 0; i < wave.length; i++) wave[i] = Math.random() * 2 - 1;
    this.#updateMix();
    setInterval(() => this.#scheduleMusic(), 90);
  }

  #updateMix() {
    if (!this.#context) return;
    for (const [channel, output] of [['effects', this.#effects], ['music', this.#music]]) {
      const level = this.#settings[`${channel}Muted`] ? 0 : this.#settings[channel];
      output.gain.setTargetAtTime(level, this.#context.currentTime, .025);
    }
  }

  #scheduleMusic() {
    if (this.#context.state !== 'running' || this.#settings.musicMuted || !this.#settings.music) return;
    const now = this.#context.currentTime;
    if (this.#nextNote < now) this.#nextNote = now + .045;
    while (this.#nextNote < now + .21) {
      const [bass, lead] = LOOP[this.#step];
      if (bass) this.#tone(this.#music, hz(bass), hz(bass), this.#nextNote, .43, .18, 'triangle');
      if (lead) {
        this.#tone(this.#music, hz(lead), hz(lead) * .997, this.#nextNote, .27, .11, 'triangle');
        this.#tone(this.#music, hz(lead) * 2, hz(lead) * 2, this.#nextNote, .08, .036, 'sine');
      }
      this.#step = (this.#step + 1) % LOOP.length;
      this.#nextNote += BEAT;
    }
  }

  #tone(output, frequency, to, at, duration, volume, type) {
    const oscillator = this.#context.createOscillator();
    const envelope = this.#context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, at);
    oscillator.frequency.exponentialRampToValueAtTime(to, at + duration);
    this.#envelope(envelope, volume, at, duration);
    oscillator.connect(envelope).connect(output);
    oscillator.start(at);
    oscillator.stop(at + duration);
  }

  #noise(output, filter, frequency, at, duration, volume) {
    const source = this.#context.createBufferSource();
    const equalizer = this.#context.createBiquadFilter();
    const envelope = this.#context.createGain();
    source.buffer = this.#noiseBuffer;
    equalizer.type = filter;
    equalizer.frequency.value = frequency;
    this.#envelope(envelope, volume, at, duration);
    source.connect(equalizer).connect(envelope).connect(output);
    source.start(at);
    source.stop(at + duration);
  }

  #envelope(envelope, volume, at, duration) {
    envelope.gain.setValueAtTime(.001, at);
    envelope.gain.linearRampToValueAtTime(volume, at + .008);
    envelope.gain.exponentialRampToValueAtTime(.001, at + duration);
  }
}
