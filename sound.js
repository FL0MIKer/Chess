/**
 * sound.js — Real wooden chess sounds (Lichess standard .mp3 with ./sounds/ + CDN fallback)
 * Offline/instant fallback uses short filtered white-noise wooden clicks (20–35ms), never blaster sweeps.
 */

const SOUND_FILES = {
  move: "Move.mp3",
  capture: "Capture.mp3",
  check: "GenericNotify.mp3",
  success: "Confirmation.mp3",
  error: "Error.mp3",
};

const CDN_SOUND_BASE = "https://raw.githubusercontent.com/lichess-org/lila/master/public/sound/standard";

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.buffers = new Map();       // key -> AudioBuffer
    this.loading = new Map();       // key -> Promise<AudioBuffer|null>
    this.noiseBuffer = null;        // cached short white-noise buffer for offline wooden thock
    this.localAvailable = null;     // null | true | false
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

  _playBuffer(key, { volume = 0.85, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    const buf = this.buffers.get(key);
    if (!ctx || !buf) return false;

    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buf;
    gain.gain.setValueAtTime(volume, ctx.currentTime + delay);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(ctx.currentTime + delay);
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
   * Offline fallback: short muted wooden knock from filtered white noise (20–35ms).
   */
  _woodNoiseKnock({ freq = 620, q = 1.4, filterType = "bandpass", duration = 0.028, gainPeak = 0.48, delay = 0 } = {}) {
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
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now);
    src.stop(now + duration + 0.005);
  }

  _playWithFallback(key, fallbackFn, opts = {}) {
    if (!this.enabled) return;
    if (this._playBuffer(key, opts)) return;
    // Kick off async download for next move and immediately play wooden noise fallback
    this._loadSound(key);
    fallbackFn();
  }

  playMove() {
    this._playWithFallback("move", () => {
      this._woodNoiseKnock({ freq: 620, q: 1.5, filterType: "bandpass", duration: 0.025, gainPeak: 0.45 });
      this._woodNoiseKnock({ freq: 240, filterType: "lowpass", duration: 0.028, gainPeak: 0.35 });
    }, { volume: 0.85 });
  }

  playCapture() {
    this._playWithFallback("capture", () => {
      this._woodNoiseKnock({ freq: 980, q: 1.2, filterType: "bandpass", duration: 0.032, gainPeak: 0.6 });
      this._woodNoiseKnock({ freq: 320, filterType: "lowpass", duration: 0.035, gainPeak: 0.5 });
    }, { volume: 0.9 });
  }

  playCheck() {
    this._playWithFallback("check", () => {
      this._woodNoiseKnock({ freq: 640, q: 1.5, filterType: "bandpass", duration: 0.024, gainPeak: 0.45 });
      this._woodNoiseKnock({ freq: 1480, q: 3.5, filterType: "bandpass", duration: 0.034, gainPeak: 0.42, delay: 0.02 });
    }, { volume: 0.85 });
  }

  playCastle() {
    if (!this.enabled) return;
    if (this.buffers.has("move")) {
      this._playBuffer("move", { volume: 0.8, delay: 0 });
      this._playBuffer("move", { volume: 0.85, delay: 0.08 });
      return;
    }
    this._loadSound("move");
    this._woodNoiseKnock({ freq: 580, q: 1.5, filterType: "bandpass", duration: 0.024, gainPeak: 0.42, delay: 0 });
    this._woodNoiseKnock({ freq: 230, filterType: "lowpass", duration: 0.026, gainPeak: 0.32, delay: 0 });
    this._woodNoiseKnock({ freq: 720, q: 1.5, filterType: "bandpass", duration: 0.026, gainPeak: 0.46, delay: 0.075 });
    this._woodNoiseKnock({ freq: 260, filterType: "lowpass", duration: 0.028, gainPeak: 0.34, delay: 0.075 });
  }

  playSuccess() {
    this._playWithFallback("success", () => {
      this._woodNoiseKnock({ freq: 1050, q: 4.0, filterType: "bandpass", duration: 0.03, gainPeak: 0.35, delay: 0 });
      this._woodNoiseKnock({ freq: 1420, q: 4.0, filterType: "bandpass", duration: 0.034, gainPeak: 0.38, delay: 0.065 });
    }, { volume: 0.75 });
  }

  playError() {
    this._playWithFallback("error", () => {
      this._woodNoiseKnock({ freq: 220, filterType: "lowpass", duration: 0.034, gainPeak: 0.55, delay: 0 });
      this._woodNoiseKnock({ freq: 180, filterType: "lowpass", duration: 0.035, gainPeak: 0.5, delay: 0.06 });
    }, { volume: 0.75 });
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
