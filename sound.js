/**
 * sound.js — Warm, Chess.com-style wooden chess sounds
 * - Uses Lichess wooden .mp3 samples (./sounds/ + CDN fallback), zero electronic notification chimes
 * - Check is a sharper, ~15–20% brighter wooden piece strike (no chime/beep)
 * - Offline fallback synthesizes authentic wooden taps via static board resonance + short filtered white noise
 */

const SOUND_FILES = {
  move: "Move.mp3",
  capture: "Capture.mp3",
  success: "Confirmation.mp3",
  error: "Error.mp3",
};

const CDN_SOUND_BASE = "https://raw.githubusercontent.com/lichess-org/lila/master/public/sound/standard";

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.buffers = new Map();
    this.loading = new Map();
    this.noiseBuffer = null;
    this.localAvailable = null;
    this.localProbePromise = null;
    this._preloaded = false;

    if (typeof window !== "undefined") {
      const warm = () => {
        if (this.enabled) this.preload();
      };
      window.addEventListener("pointerdown", warm, { once: true, passive: true });
      window.addEventListener("keydown", warm, { once: true, passive: true });
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (this.enabled && !this._preloaded) {
      this.preload();
    }
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _probeLocalSounds() {
    if (this.localAvailable !== null) {
      return Promise.resolve(this.localAvailable);
    }
    if (!this.localProbePromise) {
      this.localProbePromise = fetch(`./sounds/${SOUND_FILES.move}`, { method: "HEAD" })
        .then((res) => {
          const ct = (res.headers.get("content-type") || "").toLowerCase();
          this.localAvailable = res.ok && !ct.includes("text/html");
          return this.localAvailable;
        })
        .catch(() => {
          this.localAvailable = false;
          return false;
        });
    }
    return this.localProbePromise;
  }

  async _fetchAudioBuffer(url, ctx) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) throw new Error("HTML response instead of audio");
    const arr = await res.arrayBuffer();
    return await ctx.decodeAudioData(arr);
  }

  _loadSound(key) {
    if (this.buffers.has(key)) return Promise.resolve(this.buffers.get(key));
    if (this.loading.has(key)) return this.loading.get(key);

    const file = SOUND_FILES[key];
    if (!file) return Promise.resolve(null);

    const ctx = this._ensureCtx();
    if (!ctx) return Promise.resolve(null);

    const p = (async () => {
      try {
        const hasLocal = await this._probeLocalSounds();
        const primaryUrl = hasLocal ? `./sounds/${file}` : `${CDN_SOUND_BASE}/${file}`;
        const fallbackUrl = `${CDN_SOUND_BASE}/${file}`;

        let buf = null;
        try {
          buf = await this._fetchAudioBuffer(primaryUrl, ctx);
        } catch {
          if (hasLocal) {
            this.localAvailable = false;
            buf = await this._fetchAudioBuffer(fallbackUrl, ctx);
          }
        }
        if (buf) this.buffers.set(key, buf);
        return buf;
      } catch {
        return null;
      } finally {
        this.loading.delete(key);
      }
    })();

    this.loading.set(key, p);
    return p;
  }

  preload() {
    if (!this.enabled || this._preloaded) return;
    this._preloaded = true;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    Object.keys(SOUND_FILES).forEach((k) => {
      this._loadSound(k);
    });
  }

  _playBuffer(key, { volume = 0.85, delay = 0, playbackRate = 1.0, filter = null } = {}) {
    const ctx = this._ensureCtx();
    const buf = this.buffers.get(key);
    if (!ctx || !buf) return false;

    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(playbackRate, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);

    if (filter) {
      const bq = ctx.createBiquadFilter();
      bq.type = filter.type || "peaking";
      bq.frequency.setValueAtTime(filter.freq || 1800, now);
      if (filter.q) bq.Q.setValueAtTime(filter.q, now);
      if (filter.gain !== undefined) bq.gain.setValueAtTime(filter.gain, now);
      src.connect(bq);
      bq.connect(gain);
    } else {
      src.connect(gain);
    }

    gain.connect(ctx.destination);
    src.start(now);
    return true;
  }

  _getNoiseBuffer(ctx) {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.08);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
    return buf;
  }

  /**
   * Short damped wooden board resonance (constant frequency — zero laser/blaster sweep)
   */
  _woodBody({ freq = 185, duration = 0.024, gainPeak = 0.22, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0008, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.0018);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.004);
  }

  /**
   * Short wooden impact click from filtered white noise (16–32ms)
   */
  _woodClick({ freq = 760, q = 1.3, filterType = "bandpass", duration = 0.022, gainPeak = 0.4, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;

    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now);
    if (filterType === "bandpass") {
      filter.Q.setValueAtTime(q, now);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0008, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now);
    src.stop(now + duration + 0.004);
  }

  /**
   * Warm, distinct wooden piece placement (Chess.com feel)
   */
  playMove() {
    if (!this.enabled) return;
    if (this._playBuffer("move", {
      volume: 0.88,
      playbackRate: 0.97,
      filter: { type: "lowshelf", freq: 340, gain: 2.5 },
    })) {
      this._woodBody({ freq: 175, duration: 0.018, gainPeak: 0.08 });
      return;
    }
    this._loadSound("move");
    this._woodBody({ freq: 185, duration: 0.023, gainPeak: 0.24 });
    this._woodClick({ freq: 740, q: 1.4, filterType: "bandpass", duration: 0.021, gainPeak: 0.42 });
    this._woodClick({ freq: 270, filterType: "lowpass", duration: 0.025, gainPeak: 0.3 });
  }

  /**
   * Dense double wooden knock for captures
   */
  playCapture() {
    if (!this.enabled) return;
    if (this._playBuffer("capture", {
      volume: 0.94,
      playbackRate: 0.96,
      filter: { type: "lowshelf", freq: 380, gain: 3.0 },
    })) {
      // Subtle crisp piece-contact pre-tap + warm board thud
      this._woodClick({ freq: 1150, q: 1.5, filterType: "bandpass", duration: 0.014, gainPeak: 0.16, delay: 0 });
      this._woodBody({ freq: 155, duration: 0.024, gainPeak: 0.12, delay: 0.018 });
      return;
    }
    this._loadSound("capture");
    // First contact: piece hitting piece
    this._woodClick({ freq: 1180, q: 1.3, filterType: "bandpass", duration: 0.018, gainPeak: 0.46, delay: 0 });
    this._woodBody({ freq: 220, duration: 0.018, gainPeak: 0.18, delay: 0 });
    // Second impact 22ms later: heavier wooden board landing
    this._woodBody({ freq: 150, duration: 0.028, gainPeak: 0.34, delay: 0.022 });
    this._woodClick({ freq: 620, q: 1.2, filterType: "bandpass", duration: 0.026, gainPeak: 0.54, delay: 0.022 });
    this._woodClick({ freq: 300, filterType: "lowpass", duration: 0.03, gainPeak: 0.42, delay: 0.022 });
  }

  /**
   * Crisp, decisive wooden strike for Check (~15–20% brighter/snappier than normal move, NO bell/chime)
   */
  playCheck() {
    if (!this.enabled) return;
    if (this._playBuffer("move", {
      volume: 1.0,
      playbackRate: 1.16,
      filter: { type: "peaking", freq: 2100, q: 1.0, gain: 5.5 },
    })) {
      this._woodClick({ freq: 1850, q: 1.5, filterType: "bandpass", duration: 0.019, gainPeak: 0.24 });
      this._woodBody({ freq: 235, duration: 0.02, gainPeak: 0.12 });
      return;
    }
    this._loadSound("move");
    this._woodBody({ freq: 235, duration: 0.022, gainPeak: 0.28 });
    this._woodClick({ freq: 1550, q: 1.5, filterType: "bandpass", duration: 0.022, gainPeak: 0.52 });
    this._woodClick({ freq: 380, filterType: "lowpass", duration: 0.026, gainPeak: 0.36 });
  }

  /**
   * Double wooden placement for castling
   */
  playCastle() {
    if (!this.enabled) return;
    if (this.buffers.has("move")) {
      this._playBuffer("move", { volume: 0.8, playbackRate: 0.96, delay: 0 });
      this._playBuffer("move", { volume: 0.88, playbackRate: 1.0, delay: 0.085 });
      return;
    }
    this._loadSound("move");
    this._woodBody({ freq: 175, duration: 0.021, gainPeak: 0.2, delay: 0 });
    this._woodClick({ freq: 700, q: 1.4, filterType: "bandpass", duration: 0.02, gainPeak: 0.36, delay: 0 });
    this._woodBody({ freq: 195, duration: 0.023, gainPeak: 0.24, delay: 0.082 });
    this._woodClick({ freq: 820, q: 1.4, filterType: "bandpass", duration: 0.022, gainPeak: 0.42, delay: 0.082 });
  }

  playSuccess() {
    if (!this.enabled) return;
    if (this._playBuffer("success", { volume: 0.72 })) return;
    this._loadSound("success");
    this._woodClick({ freq: 1120, q: 3.2, filterType: "bandpass", duration: 0.024, gainPeak: 0.3, delay: 0 });
    this._woodClick({ freq: 1480, q: 3.2, filterType: "bandpass", duration: 0.028, gainPeak: 0.34, delay: 0.065 });
  }

  playError() {
    if (!this.enabled) return;
    if (this._playBuffer("error", { volume: 0.72 })) return;
    this._loadSound("error");
    this._woodBody({ freq: 140, duration: 0.028, gainPeak: 0.26, delay: 0 });
    this._woodClick({ freq: 240, filterType: "lowpass", duration: 0.03, gainPeak: 0.45, delay: 0 });
    this._woodBody({ freq: 120, duration: 0.03, gainPeak: 0.24, delay: 0.065 });
  }

  playForMove(moveObj) {
    if (!moveObj) return this.playMove();
    if (moveObj.san && (moveObj.san.includes("+") || moveObj.san.includes("#"))) {
      return this.playCheck();
    }
    if (moveObj.flags && (moveObj.flags.includes("k") || moveObj.flags.includes("q"))) {
      return this.playCastle();
    }
    if (moveObj.captured || (moveObj.san && moveObj.san.includes("x"))) {
      return this.playCapture();
    }
    return this.playMove();
  }
}

export const sound = new SoundEngine();
