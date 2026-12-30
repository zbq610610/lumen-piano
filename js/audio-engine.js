/*!
 * LUMEN · sample-based concert piano
 * Performance samples: Salamander Grand Piano V2 (Yamaha C5) by Alexander Holm,
 * CC BY 3.0 · bundled locally as Base64 so no network is required at runtime.
 *
 * Every key is mapped to its nearest minor-third sample and pitch-shifted by at
 * most ±1.5 semitones. Samples are trimmed with a cosine tail, RMS-normalised,
 * shaped per velocity, then routed through a generated convolution hall.
 * Three timbres: Concert Hall, Felt (softened top + gentle attack), Crystal.
 */
(function (global) {
  'use strict';

  const SAMPLE_NAMES = [
    'A0', 'C1', 'Ds1', 'Fs1', 'A1', 'C2', 'Ds2', 'Fs2', 'A2', 'C3',
    'Ds3', 'Fs3', 'A3', 'C4', 'Ds4', 'Fs4', 'A4', 'C5', 'Ds5', 'Fs5',
    'A5', 'C6', 'Ds6', 'Fs6', 'A6', 'C7', 'Ds7', 'Fs7', 'A7', 'C8'
  ];
  const SAMPLE_ROOTS = SAMPLE_NAMES.map((_, index) => 21 + index * 3);
  const TARGET_SAMPLE_RMS = 0.1;

  const PRESETS = {
    hall: {
      id: 'hall',
      name: '音乐厅',
      english: 'Concert Hall',
      description: '真实三角钢琴，开阔、自然的厅堂混响。',
      attack: 0.0025,
      release: 0.16,
      gain: 0.98,
      reverb: 0.26,
      wetHighpass: 170,
      wetLowpass: 6200,
      toneLowpass: 20000,
      toneHighShelf: 0.8,
      toneHighShelfFreq: 2600,
      impulseSeconds: 3.5,
      impulseDecay: 2.6
    },
    felt: {
      id: 'felt',
      name: '毛毡',
      english: 'Felt Piano',
      description: '柔和、贴近耳边的毛毡钢琴，像深夜的一盏灯。',
      attack: 0.01,
      release: 0.22,
      gain: 0.98,
      reverb: 0.19,
      wetHighpass: 150,
      wetLowpass: 3200,
      toneLowpass: 2500,
      toneHighShelf: -2.5,
      toneHighShelfFreq: 1800,
      impulseSeconds: 2.4,
      impulseDecay: 2.9
    },
    crystal: {
      id: 'crystal',
      name: '水晶',
      english: 'Crystal',
      description: '明亮通透、泛音清楚的琴声，像光一样散开。',
      attack: 0.0012,
      release: 0.22,
      gain: 0.92,
      reverb: 0.36,
      wetHighpass: 220,
      wetLowpass: 8500,
      toneLowpass: 20000,
      toneHighShelf: 3.0,
      toneHighShelfFreq: 2800,
      impulseSeconds: 4.2,
      impulseDecay: 2.35
    }
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function base64ToArrayBuffer(base64) {
    const binary = global.atob(base64);
    const length = binary.length;
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  class PianoAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.compressor = null;
      this.dryBus = null;
      this.wetBus = null;
      this.dryToneLP = null;
      this.dryToneHS = null;
      this.wetHP = null;
      this.wetLP = null;
      this.convolver = null;
      this.voices = new Set();
      this.samples = new Map();
      this._impulses = new Map();
      this._samplesReady = false;
      this._preloadPromise = null;
      this.preset = 'hall';
      this.volume = 0.78;
      this.lastError = null;
      this.maxSampleSeconds = (global.innerWidth && global.innerWidth < 720) ? 4.2 : 6.2;
      this._sampleSource = global.LumenPianoSamples ? global.LumenPianoSamples.meta : null;
    }

    get running() {
      return !!this.ctx && this.ctx.state === 'running';
    }

    get presetInfo() {
      return PRESETS[this.preset] || PRESETS.hall;
    }

    get samplesReady() {
      return this._samplesReady;
    }

    get sampleInfo() {
      return {
        ready: this._samplesReady,
        count: this.samples.size,
        expected: SAMPLE_NAMES.length,
        bytes: this._samplesReady
          ? Array.from(this.samples.values()).reduce((total, entry) => total + entry.buffer.length * entry.buffer.numberOfChannels * 4, 0)
          : 0,
        source: this._sampleSource ? this._sampleSource.name : ''
      };
    }

    /* --------------------------------------------------------------------
       Sample bank: decode once in the background, sequentially to keep
       peak memory modest. Uses an OfflineAudioContext when available so
       decoding can happen before the user presses Play.
       -------------------------------------------------------------------- */
    preload() {
      if (this._samplesReady) return Promise.resolve(true);
      if (this._preloadPromise) return this._preloadPromise;
      const bank = global.LumenPianoSamples;
      if (!bank || !bank.data) {
        this._preloadPromise = Promise.resolve(false);
        return this._preloadPromise;
      }
      const Offline = global.OfflineAudioContext || global.webkitOfflineAudioContext;
      if (!Offline) {
        this._preloadPromise = Promise.resolve(false);
        return this._preloadPromise;
      }
      this._preloadPromise = this._decodeSamplesWith(new Offline(2, 1, 44100))
        .then(() => this._samplesReady)
        .catch((error) => {
          this.lastError = error;
          return false;
        });
      return this._preloadPromise;
    }

    async _decodeSamplesWith(decodeCtx) {
      const bank = global.LumenPianoSamples;
      if (!bank || !bank.data) return false;
      const roots = Array.isArray(bank.roots) && bank.roots.length === SAMPLE_NAMES.length
        ? bank.roots
        : SAMPLE_ROOTS;
      const targetRate = decodeCtx.sampleRate;
      const maxSeconds = this.maxSampleSeconds;

      for (let index = 0; index < SAMPLE_NAMES.length; index++) {
        const name = SAMPLE_NAMES[index];
        const root = roots[index];
        if (!bank.data[name] || this.samples.has(root)) continue;

        let decoded = null;
        try {
          const raw = base64ToArrayBuffer(bank.data[name]);
          decoded = await decodeCtx.decodeAudioData(raw);
        } catch (_) {
          continue;
        }
        try {
          const sourceRate = decoded.sampleRate;
          const frames = Math.max(1, Math.min(decoded.length, Math.floor(maxSeconds * sourceRate)));
          const channels = Math.min(2, decoded.numberOfChannels);
          const buffer = decodeCtx.createBuffer(channels, frames, sourceRate);
          const statFrames = Math.min(frames, Math.floor(Math.min(2.4, maxSeconds) * sourceRate));
          let sumSquares = 0;
          let statCount = 0;
          const fadeFrames = Math.min(frames, Math.floor(sourceRate * 0.38));

          for (let ch = 0; ch < channels; ch++) {
            const source = decoded.getChannelData(ch);
            const data = buffer.getChannelData(ch);
            data.set(source.subarray(0, frames));
            for (let i = 0; i < statFrames; i += 4) {
              sumSquares += data[i] * data[i];
              statCount++;
            }
            // Cosine tail so a trimmed sample never ends with a click.
            for (let i = 0; i < fadeFrames; i++) {
              const fade = 0.5 * (1 + Math.cos((Math.PI * i) / fadeFrames));
              data[frames - fadeFrames + i] *= fade;
            }
          }
          const rms = Math.sqrt(sumSquares / Math.max(1, statCount));
          const normGain = TARGET_SAMPLE_RMS / Math.max(rms, 0.0025);
          this.samples.set(root, {
            root,
            name,
            buffer,
            rms,
            gain: normGain,
            duration: frames / sourceRate,
            channels
          });
        } catch (_) {
          /* skip an individual damaged sample */
        }
        decoded = null;
        // Yield briefly so page interactions stay responsive while 30 short
        // MP3s are decoded in the background.
        await new Promise((resolve) => global.setTimeout(resolve, 0));
      }
      this._samplesReady = this.samples.size > 0;
      return this._samplesReady;
    }

    _getSampleForNote(midi) {
      if (!this.samples.size) return null;
      const index = clamp(Math.round((midi - 21) / 3), 0, SAMPLE_NAMES.length - 1);
      const exact = this.samples.get(SAMPLE_ROOTS[index]);
      if (exact) return exact;
      let best = null;
      let bestDistance = Infinity;
      for (const [root, entry] of this.samples) {
        const distance = Math.abs(root - midi);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = entry;
        }
      }
      return best;
    }

    /* --------------------------------------------------------------------
       Graph
       -------------------------------------------------------------------- */
    async ensure() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          try { await this.ctx.resume(); } catch (_) { /* gesture required */ }
        }
        return this.ctx;
      }
      if (!this._buildPromise) {
        this._buildPromise = this._build().catch((error) => {
          this.lastError = error;
          this._buildPromise = null;
          throw error;
        });
      }
      return this._buildPromise;
    }

    async _build() {
      const AudioContextClass = global.AudioContext || global.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio is not supported');
      const ctx = new AudioContextClass({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this._masterGain();
      master.connect(ctx.destination);

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10.5;
      limiter.knee.value = 16;
      limiter.ratio.value = 2.6;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.22;
      limiter.connect(master);

      // Dry path: piano body → gentle preset tone shaping → limiter.
      const dryBus = ctx.createGain();
      dryBus.gain.value = 1;
      const toneLP = ctx.createBiquadFilter();
      toneLP.type = 'lowpass';
      toneLP.frequency.value = 20000;
      toneLP.Q.value = 0.3;
      const toneHS = ctx.createBiquadFilter();
      toneHS.type = 'highshelf';
      toneHS.frequency.value = 2600;
      toneHS.gain.value = 0;
      dryBus.connect(toneLP);
      toneLP.connect(toneHS);
      toneHS.connect(limiter);

      // Wet path: parallel plate/hall generated per timbre.
      const wetBus = ctx.createGain();
      wetBus.gain.value = 0.26;
      const wetHP = ctx.createBiquadFilter();
      wetHP.type = 'highpass';
      wetHP.frequency.value = 170;
      const wetLP = ctx.createBiquadFilter();
      wetLP.type = 'lowpass';
      wetLP.frequency.value = 6200;
      wetLP.Q.value = 0.25;
      const convolver = ctx.createConvolver();
      wetBus.connect(wetHP);
      wetHP.connect(wetLP);
      wetLP.connect(convolver);
      convolver.connect(limiter);

      this.master = master;
      this.compressor = limiter;
      this.dryBus = dryBus;
      this.wetBus = wetBus;
      this.dryToneLP = toneLP;
      this.dryToneHS = toneHS;
      this.wetHP = wetHP;
      this.wetLP = wetLP;
      this.convolver = convolver;
      this._applyPreset(true);
      return ctx;
    }

    _makeImpulse(ctx, preset) {
      const rate = ctx.sampleRate;
      const length = Math.max(1, Math.floor(rate * preset.impulseSeconds));
      const buffer = ctx.createBuffer(2, length, rate);
      for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < length; i++) {
          const progress = i / length;
          const white = Math.random() * 2 - 1;
          // Pink-ish noise so the hall tail stays silky rather than hissy.
          b0 = 0.99765 * b0 + white * 0.0990460;
          b1 = 0.96300 * b1 + white * 0.2965164;
          b2 = 0.57000 * b2 + white * 1.0526913;
          const pink = (b0 + b1 + b2 + white * 0.1848) * 0.15;
          const decay = Math.pow(1 - progress, preset.impulseDecay) * Math.exp(-progress * 1.35);
          const bloom = Math.min(1, i / (rate * 0.025));
          data[i] = pink * decay * bloom;
        }
      }
      return buffer;
    }

    _getImpulse(preset) {
      if (!this.convolver) return null;
      if (!this._impulses.has(preset.id)) {
        this._impulses.set(preset.id, this._makeImpulse(this.ctx, preset));
      }
      return this._impulses.get(preset.id);
    }

    _applyPreset(immediate = false) {
      if (!this.ctx) return;
      const p = this.presetInfo;
      const now = this.ctx.currentTime;
      const set = (param, value) => {
        if (!param) return;
        try {
          if (immediate) param.value = value;
          else param.setTargetAtTime(value, now, 0.055);
        } catch (_) { /* ignored */ }
      };
      set(this.wetBus.gain, p.reverb);
      set(this.wetHP.frequency, p.wetHighpass);
      set(this.wetLP.frequency, p.wetLowpass);
      set(this.dryToneLP.frequency, p.toneLowpass);
      set(this.dryToneHS.frequency, p.toneHighShelfFreq);
      set(this.dryToneHS.gain, p.toneHighShelf);
      const impulse = this._getImpulse(p);
      if (impulse && this.convolver.buffer !== impulse) this.convolver.buffer = impulse;
    }

    async resume() {
      try {
        await this.preload();
        await this.ensure();
      } catch (error) {
        this.lastError = error;
        return false;
      }
      if (this.ctx && this.ctx.state !== 'running') {
        try { await this.ctx.resume(); } catch (_) { /* gesture required */ }
      }
      // Extremely old browsers without OfflineAudioContext: decode using the
      // real context after it has been resumed.
      if (this.ctx && !this._samplesReady && this.samples.size === 0) {
        try { await this._decodeSamplesWith(this.ctx); } catch (_) { /* keep fallback */ }
      }
      return this.running;
    }

    setVolume(value) {
      this.volume = clamp(Number(value) || 0, 0, 1);
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this._masterGain(), this.ctx.currentTime, 0.04);
      }
    }

    setPreset(id) {
      if (!PRESETS[id]) return;
      this.preset = id;
      this._applyPreset(false);
    }

    _masterGain() {
      return Math.pow(clamp(this.volume, 0, 1), 1.25) * 1.0;
    }

    /* --------------------------------------------------------------------
       Note playback
       -------------------------------------------------------------------- */
    scheduleNote(midi, velocity, when, duration) {
      if (!this.ctx || this.ctx.state !== 'running') return false;
      const entry = this._getSampleForNote(midi);
      if (!entry) return this._scheduleFallback(midi, velocity, when, duration);

      const ctx = this.ctx;
      const p = this.presetInfo;
      const now = ctx.currentTime;
      const start = Math.max(when, now + 0.004);
      const vel = clamp(velocity || 0.6, 0.05, 1);
      const dur = clamp(duration || 0.5, 0.07, 14);
      const rate = Math.pow(2, (midi - entry.root) / 12);

      const gate = ctx.createGain();
      const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = (((midi - 21) / 87) * 2 - 1) * 0.34;
        gate.connect(panner);
        panner.connect(this.dryBus);
        panner.connect(this.wetBus);
      } else {
        gate.connect(this.dryBus);
        gate.connect(this.wetBus);
      }

      const source = ctx.createBufferSource();
      source.buffer = entry.buffer;
      source.playbackRate.value = rate;

      // Quieter strikes are mellow; louder ones open the top end. This adds
      // a natural velocity dimension on top of the recorded sample.
      let tailNode = source;
      const cutoff = Math.min(1800 + 15000 * Math.pow(vel, 0.85), 18000);
      if (cutoff < 16500) {
        const velocityFilter = ctx.createBiquadFilter();
        velocityFilter.type = 'lowpass';
        velocityFilter.frequency.value = cutoff;
        velocityFilter.Q.value = 0.25;
        source.connect(velocityFilter);
        tailNode = velocityFilter;
      }
      tailNode.connect(gate);

      const amp = entry.gain * p.gain * (0.16 + 0.9 * Math.pow(vel, 1.35));
      const attack = Math.max(0.0012, p.attack);
      const offAt = Math.max(start + dur, start + attack + 0.035);
      gate.gain.setValueAtTime(0, start);
      gate.gain.linearRampToValueAtTime(amp, start + attack);
      gate.gain.setValueAtTime(amp, Math.max(start + attack, offAt - 0.01));
      gate.gain.setTargetAtTime(0, offAt, p.release);

      const sampleEnd = start + entry.buffer.duration / rate;
      const stopAt = Math.min(sampleEnd, offAt + p.release * 7 + 0.05);
      source.start(start);
      try { source.stop(Math.max(stopAt, start + 0.08)); } catch (_) { /* ignored */ }

      const voice = {
        gate,
        panner,
        sources: [source],
        endAt: Math.min(sampleEnd, offAt + p.release * 6),
        live: true
      };
      this.voices.add(voice);

      if (this.voices.size > 140) {
        for (const old of this.voices) {
          if (!old.live || old.endAt < now) this.voices.delete(old);
          if (this.voices.size <= 100) break;
        }
      }
      return true;
    }

    _scheduleFallback(midi, velocity, when, duration) {
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return false;
      const p = this.presetInfo;
      const start = Math.max(when, ctx.currentTime + 0.004);
      const vel = clamp(velocity || 0.6, 0.05, 1);
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const dur = clamp(duration || 0.5, 0.07, 14);
      const gate = ctx.createGain();
      const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = (((midi - 21) / 87) * 2 - 1) * 0.34;
        gate.connect(panner);
        panner.connect(this.dryBus);
        panner.connect(this.wetBus);
      } else {
        gate.connect(this.dryBus);
        gate.connect(this.wetBus);
      }
      const amp = 0.14 * (0.25 + 0.7 * vel);
      const attack = Math.max(0.002, p.attack);
      const offAt = Math.max(start + dur, start + attack + 0.035);
      gate.gain.setValueAtTime(0, start);
      gate.gain.linearRampToValueAtTime(amp, start + attack);
      gate.gain.setTargetAtTime(0, offAt, p.release);
      const sources = [];
      for (let n = 1; n <= 3; n++) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = freq * n * Math.sqrt(1 + 0.00035 * n * n);
        const g = ctx.createGain();
        g.gain.value = 1 / Math.pow(n, 1.6);
        osc.connect(g);
        g.connect(gate);
        osc.start(start);
        osc.stop(offAt + p.release * 7 + 0.05);
        sources.push(osc);
      }
      this.voices.add({ gate, panner, sources, endAt: offAt + p.release * 6, live: true });
      return true;
    }

    /** Fade out everything currently sounding or already scheduled. */
    stopAll(fade = 0.06) {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const stopAt = now + Math.max(0.015, fade);
      for (const voice of this.voices) {
        voice.live = false;
        try {
          voice.gate.gain.cancelScheduledValues(now);
          voice.gate.gain.setTargetAtTime(0, now, Math.max(0.008, fade / 4));
        } catch (_) { /* ignored */ }
        for (const source of voice.sources) {
          try { source.stop(stopAt); } catch (_) { /* already ended */ }
        }
      }
      this.voices.clear();
    }

    getVoiceCount() {
      if (!this.ctx) return 0;
      const now = this.ctx.currentTime;
      let count = 0;
      for (const voice of this.voices) {
        if (voice.live && voice.endAt >= now) count++;
      }
      return count;
    }
  }

  global.LumenAudio = { PianoAudio, PRESETS };
})(typeof window !== 'undefined' ? window : globalThis);
