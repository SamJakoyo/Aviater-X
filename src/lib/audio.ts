const AUDIO_PREFS_KEY = 'avx_audio_prefs_v1';

interface StoredAudioPrefs {
  muted: boolean;
  volume: number;
  engineEnabled: boolean;
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private unlockBound = false;

  // Continuous flight engine hum nodes
  private engineActive = false;
  private engineGain: GainNode | null = null;
  private engineOscMain: OscillatorNode | null = null;
  private engineOscSub: OscillatorNode | null = null;
  private engineNoise: AudioBufferSourceNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;

  // Rate-limiting for multiplier ticks
  private lastTickTimeMs = 0;

  private _muted = false;
  private _volume = 0.75;
  private _engineEnabled = true;

  constructor() {
    this.loadPrefs();
    this.bindGestureUnlock();
  }

  private loadPrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(AUDIO_PREFS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<StoredAudioPrefs>;
      if (typeof parsed.muted === 'boolean') this._muted = parsed.muted;
      if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
        this._volume = Math.max(0, Math.min(1, parsed.volume));
      }
      if (typeof parsed.engineEnabled === 'boolean') this._engineEnabled = parsed.engineEnabled;
    } catch {
      // Ignore storage read errors
    }
  }

  private savePrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      const payload: StoredAudioPrefs = {
        muted: this._muted,
        volume: Number(this._volume.toFixed(2)),
        engineEnabled: this._engineEnabled,
      };
      localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  private bindGestureUnlock(): void {
    if (this.unlockBound || typeof window === 'undefined') return;
    this.unlockBound = true;
    const unlock = () => {
      if (this._muted) return;
      const ctx = this.ensureContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
  }

  public get muted(): boolean {
    return this._muted;
  }

  public set muted(val: boolean) {
    this._muted = Boolean(val);
    this.applyMasterVolume();
    if (this._muted) {
      this.stopFlightEngine(true);
    }
    this.savePrefs();
  }

  public get volume(): number {
    return this._volume;
  }

  public setVolume(val: number): void {
    this._volume = Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0.75));
    if (this._volume > 0 && this._muted) {
      this._muted = false;
    }
    this.applyMasterVolume();
    this.savePrefs();
  }

  public get engineEnabled(): boolean {
    return this._engineEnabled;
  }

  public setEngineEnabled(enabled: boolean): void {
    this._engineEnabled = Boolean(enabled);
    if (!this._engineEnabled) {
      this.stopFlightEngine(false);
    }
    this.savePrefs();
  }

  private applyMasterVolume(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this._muted ? 0 : this._volume;
    try {
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.setValueAtTime(-16, this.ctx.currentTime);
      this.compressor.knee.setValueAtTime(18, this.ctx.currentTime);
      this.compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
      this.compressor.attack.setValueAtTime(0.004, this.ctx.currentTime);
      this.compressor.release.setValueAtTime(0.18, this.ctx.currentTime);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this._muted ? 0 : this._volume, this.ctx.currentTime);

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.createPinkNoiseBuffer(this.ctx, 2.0);
    }
    return this.ctx;
  }

  private getOutputBus(fromUserGesture = false): { ctx: AudioContext; bus: AudioNode } | null {
    if (this._muted || this._volume <= 0.001) return null;
    if (!fromUserGesture) {
      if (!this.ctx || !this.compressor || this.ctx.state !== 'running') {
        return null;
      }
      return { ctx: this.ctx, bus: this.compressor };
    }
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor) return null;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    return { ctx, bus: this.compressor };
  }

  private createPinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Paul Kellet pink-noise approximation for warm turbine/air sound
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    return buffer;
  }

  /**
   * Multi-layered jet/propeller takeoff: turbine spool-up + swept air whoosh + sub ignition punch.
   */
  public playTakeoff(): void {
    const out = this.getOutputBus();
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;

    // 1. Sub-bass ignition punch
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(118, now);
    subOsc.frequency.exponentialRampToValueAtTime(48, now + 0.22);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.22, now + 0.02);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    subOsc.connect(subGain);
    subGain.connect(bus);
    subOsc.start(now);
    subOsc.stop(now + 0.3);

    // 2. Dual detuned turbine spool-up through rising low-pass filter
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(3.2, now);
    filter.frequency.setValueAtTime(260, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 0.62);

    const turbineGain = ctx.createGain();
    turbineGain.gain.setValueAtTime(0.001, now);
    turbineGain.gain.linearRampToValueAtTime(0.11, now + 0.14);
    turbineGain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
    filter.connect(turbineGain);
    turbineGain.connect(bus);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(92, now);
    osc1.frequency.exponentialRampToValueAtTime(340, now + 0.65);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(138.5, now);
    osc2.frequency.exponentialRampToValueAtTime(512, now + 0.65);

    osc1.connect(filter);
    osc2.connect(filter);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.75);
    osc2.stop(now + 0.75);

    // 3. Swept pink-noise jet air whoosh
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(1.5, now);
      bp.frequency.setValueAtTime(280, now);
      bp.frequency.exponentialRampToValueAtTime(1900, now + 0.58);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.18, now + 0.16);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      noise.start(now);
      noise.stop(now + 0.74);
    }

    if (this._engineEnabled) {
      this.startFlightEngine();
    }
  }

  /**
   * Subtle continuous cockpit engine hum that scales smoothly with the multiplier during flight.
   */
  public startFlightEngine(): void {
    if (!this._engineEnabled || this.engineActive) return;
    const out = this.getOutputBus();
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(1.8, now);
    filter.frequency.setValueAtTime(260, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.45);

    const oscMain = ctx.createOscillator();
    oscMain.type = 'triangle';
    oscMain.frequency.setValueAtTime(78, now);

    const oscSub = ctx.createOscillator();
    oscSub.type = 'sawtooth';
    oscSub.frequency.setValueAtTime(117.3, now);

    const subMix = ctx.createGain();
    subMix.gain.setValueAtTime(0.32, now);

    oscMain.connect(filter);
    oscSub.connect(subMix);
    subMix.connect(filter);

    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      noise.loop = true;
      const airMix = ctx.createGain();
      airMix.gain.setValueAtTime(0.28, now);
      noise.connect(airMix);
      airMix.connect(filter);
      noise.start(now);
      this.engineNoise = noise;
    }

    filter.connect(gain);
    gain.connect(bus);

    oscMain.start(now);
    oscSub.start(now);

    this.engineFilter = filter;
    this.engineGain = gain;
    this.engineOscMain = oscMain;
    this.engineOscSub = oscSub;
    this.engineActive = true;
  }

  public updateFlightEngine(multiplier: number): void {
    if (!this.engineActive || !this.ctx || !this.engineOscMain || !this.engineOscSub || !this.engineFilter) {
      return;
    }
    const clamped = Math.max(1, Math.min(100, multiplier));
    const logProgress = Math.log10(clamped); // 0 at 1x, 1 at 10x, 2 at 100x
    const mainFreq = 78 + logProgress * 92;
    const subFreq = mainFreq * 1.503;
    const cutoff = 260 + logProgress * 920;
    const now = this.ctx.currentTime;
    try {
      this.engineOscMain.frequency.setTargetAtTime(mainFreq, now, 0.08);
      this.engineOscSub.frequency.setTargetAtTime(subFreq, now, 0.08);
      this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.08);
    } catch {
      // Ignore scheduling races
    }
  }

  public stopFlightEngine(immediate = false): void {
    if (!this.engineActive) return;
    this.engineActive = false;
    const ctx = this.ctx;
    const gain = this.engineGain;
    const oscMain = this.engineOscMain;
    const oscSub = this.engineOscSub;
    const noise = this.engineNoise;

    this.engineGain = null;
    this.engineOscMain = null;
    this.engineOscSub = null;
    this.engineNoise = null;
    this.engineFilter = null;

    if (!ctx || !gain) return;
    const fadeSec = immediate ? 0.06 : 0.2;
    const now = ctx.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
      const stopAt = now + fadeSec + 0.03;
      oscMain?.stop(stopAt);
      oscSub?.stop(stopAt);
      noise?.stop(stopAt);
    } catch {
      // Ignore already-stopped nodes
    }
  }

  /**
   * Ascending tactile multiplier tick + harmonic milestone chimes at 2x, 5x, 10x, 25x, 50x, 100x.
   */
  public playMultiplierTick(multiplier: number, isMilestone = false): void {
    const out = this.getOutputBus();
    if (!out) return;
    const perfNow = performance.now();
    if (!isMilestone && perfNow - this.lastTickTimeMs < 95) return;
    this.lastTickTimeMs = perfNow;

    const { ctx, bus } = out;
    const now = ctx.currentTime;
    const logProgress = Math.log10(Math.max(1, Math.min(100, multiplier)));

    if (isMilestone) {
      // Shimmering cockpit tier milestone chord (e.g. 2x purple, 10x pink)
      const baseFreq = multiplier >= 10 ? 880 : multiplier >= 5 ? 740 : 659.25;
      const intervals = multiplier >= 10 ? [1, 1.25, 1.5, 2] : [1, 1.25, 1.5];
      intervals.forEach((ratio, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
        const startAt = now + idx * 0.04;
        osc.frequency.setValueAtTime(baseFreq * ratio, startAt);
        gain.gain.setValueAtTime(0.001, startAt);
        gain.gain.linearRampToValueAtTime(0.075, startAt + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0008, startAt + 0.34);
        osc.connect(gain);
        gain.connect(bus);
        osc.start(startAt);
        osc.stop(startAt + 0.36);
      });
      return;
    }

    // Crisp ascending multiplier tick
    const freq = 540 + logProgress * 620;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.12, now + 0.032);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.048);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  /**
   * Celebratory multi-harmonic cash-out chime (scales richness for high-multiplier wins).
   */
  public playCashout(multiplier = 2): void {
    const out = this.getOutputBus(true);
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;

    const isBigWin = multiplier >= 5;
    const notes = isBigWin
      ? [523.25, 659.25, 783.99, 987.77, 1046.5, 1318.5] // C5 E5 G5 B5 C6 E6
      : [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6

    notes.forEach((freq, i) => {
      const startAt = now + i * 0.055;
      // Warm body tone
      const body = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(freq, startAt);
      bodyGain.gain.setValueAtTime(0.001, startAt);
      bodyGain.gain.linearRampToValueAtTime(0.11, startAt + 0.012);
      bodyGain.gain.exponentialRampToValueAtTime(0.0008, startAt + 0.34);
      body.connect(bodyGain);
      bodyGain.connect(bus);
      body.start(startAt);
      body.stop(startAt + 0.36);

      // Sparkle octave overtone (coin/register shimmer)
      const shimmer = ctx.createOscillator();
      const shimmerGain = ctx.createGain();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(freq * 2, startAt);
      shimmerGain.gain.setValueAtTime(0.001, startAt);
      shimmerGain.gain.linearRampToValueAtTime(0.042, startAt + 0.008);
      shimmerGain.gain.exponentialRampToValueAtTime(0.0008, startAt + 0.22);
      shimmer.connect(shimmerGain);
      shimmerGain.connect(bus);
      shimmer.start(startAt);
      shimmer.stop(startAt + 0.24);
    });
  }

  /**
   * Dramatic "FLEW AWAY!" crash sound: Doppler jet dive + sub-bass impact + filtered airburst.
   */
  public playCrash(multiplier = 1.5): void {
    this.stopFlightEngine(true);
    const out = this.getOutputBus();
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;

    // 1. Sub-bass impact drop
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.42);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.28, now + 0.015);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    sub.connect(subGain);
    subGain.connect(bus);
    sub.start(now);
    sub.stop(now + 0.5);

    // 2. Doppler fly-away pitch descent (detuned sawtooth pair through closing filter)
    const startFreq = Math.min(520, 260 + Math.log10(Math.max(1, multiplier)) * 180);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(2.6, now);
    filter.frequency.setValueAtTime(2100, now);
    filter.frequency.exponentialRampToValueAtTime(130, now + 0.48);

    const sweepGain = ctx.createGain();
    sweepGain.gain.setValueAtTime(0.001, now);
    sweepGain.gain.linearRampToValueAtTime(0.13, now + 0.025);
    sweepGain.gain.exponentialRampToValueAtTime(0.001, now + 0.54);
    filter.connect(sweepGain);
    sweepGain.connect(bus);

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(startFreq, now);
    oscA.frequency.exponentialRampToValueAtTime(48, now + 0.5);

    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(startFreq * 1.015, now);
    oscB.frequency.exponentialRampToValueAtTime(42, now + 0.52);

    oscA.connect(filter);
    oscB.connect(filter);
    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + 0.55);
    oscB.stop(now + 0.55);

    // 3. Filtered exhaust airburst
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(1.1, now);
      bp.frequency.setValueAtTime(1100, now);
      bp.frequency.exponentialRampToValueAtTime(160, now + 0.45);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.22, now + 0.018);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      noise.start(now);
      noise.stop(now + 0.52);
    }
  }

  /**
   * Tactile bet lock-in sound (double-tone confirmation chip).
   */
  public playBetPlaced(): void {
    const out = this.getOutputBus(true);
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;
    [440, 660].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = now + idx * 0.038;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.075, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.09);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(t);
      osc.stop(t + 0.1);
    });
  }

  /**
   * Soft cockpit countdown pulse for the final seconds before takeoff.
   */
  public playCountdownTick(secondsLeft: number): void {
    const out = this.getOutputBus();
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const freq = secondsLeft <= 1 ? 880 : 620;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.04, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.07);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  /**
   * Clean subtle UI click for buttons and stake presets.
   */
  public playClick(): void {
    const out = this.getOutputBus(true);
    if (!out) return;
    const { ctx, bus } = out;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.032);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.05);
  }
}

export const soundEngine = new SoundEngine();
