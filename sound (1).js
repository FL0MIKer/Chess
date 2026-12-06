/**
 * sound.js — Real local .mp3 chess sounds via Audio pool (zero synthetic clicks by default)
 * Priority: ./sounds/{move,capture,check,castle,promote}.mp3
 * Quiet Web Audio wooden tap is used ONLY as a fallback if an .mp3 file is missing.
 */

const LOCAL_SOUNDS = {
  move: "./sounds/move.mp3",
  capture: "./sounds/capture.mp3",
  check: "./sounds/check.mp3",
  castle: "./sounds/castle.mp3",
  promote: "./sounds/promote.mp3",
  success: "./sounds/move.mp3",
  error: "./sounds/capture.mp3",
};

const POOL_SIZE = 3;

class SoundEngine {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this.noiseBuffer = null;
    this.pools = new Map();       // url -> { items: HTMLAudioElement[], idx: number }
    this.missingUrls = new Set(); // urls that failed to load (avoid repeated 404s)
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

  _getPool(url) {
    if (this.missingUrls.has(url)) return null;
    let pool = this.pools.get(url);
    if (!pool) {
      const items = [];
      for (let i = 0; i < POOL_SIZE; i++) {
        const audio = new Audio(url);
        audio.preload = "auto";
        audio.addEventListener("error", () => {
          this.missingUrls.add(url);
        }, { once: true });
        items.push(audio);
      }
      pool = { items, idx: 0 };
      this.pools.set(url, pool);
    }
    return pool;
  }

  preload() {
    if (!this.enabled || this._preloaded || typeof Audio === "undefined") return;
    this._preloaded = true;
    const uniqueUrls = new Set(Object.values(LOCAL_SOUNDS));
    for (const url of uniqueUrls) {
      this._getPool(url);
    }
  }

  _playLocal(key, fallbackFn, { volume = 0.9 } = {}) {
    if (!this.enabled) return;
    const url = LOCAL_SOUNDS[key];
    if (!url || typeof Audio === "undefined" || this.missingUrls.has(url)) {
      if (fallbackFn) fallbackFn();
      return;
    }

    const pool = this._getPool(url);
    if (!pool) {
      if (fallbackFn) fallbackFn();
      return;
    }

    const audio = pool.items[pool.idx];
    pool.idx = (pool.idx + 1) % pool.items.length;

    try {
      audio.volume = volume;
      audio.currentTime = 0;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          // If file is missing or blocked, mark missing only when media error occurred
          if (audio.error) {
            this.missingUrls.add(url);
          }
          if (fallbackFn) fallbackFn();
        });
      }
    } catch {
      if (fallbackFn) fallbackFn();
    }
  }

  // ---- Quiet Web Audio fallback (used ONLY if local .mp3 is missing) ----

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

  _getNoiseBuffer(ctx) {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
    return buf;
  }

  _quietWoodFallback({ freq = 650, duration = 0.022, gainPeak = 0.14, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;

    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(1.4, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0008, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.004);
  }

  // ---- Public API ----

  playMove() {
    this._playLocal("move", () => {
      this._quietWoodFallback({ freq: 640, duration: 0.022, gainPeak: 0.14 });
    }, { volume: 0.9 });
  }

  playCapture() {
    this._playLocal("capture", () => {
      this._quietWoodFallback({ freq: 920, duration: 0.018, gainPeak: 0.16, delay: 0 });
      this._quietWoodFallback({ freq: 520, duration: 0.024, gainPeak: 0.18, delay: 0.02 });
    }, { volume: 0.95 });
  }

  playCheck() {
    this._playLocal("check", () => {
      this._quietWoodFallback({ freq: 1250, duration: 0.022, gainPeak: 0.18 });
    }, { volume: 0.95 });
  }

  playCastle() {
    this._playLocal("castle", () => {
      this._quietWoodFallback({ freq: 620, duration: 0.02, gainPeak: 0.13, delay: 0 });
      this._quietWoodFallback({ freq: 700, duration: 0.022, gainPeak: 0.15, delay: 0.08 });
    }, { volume: 0.9 });
  }

  playPromote() {
    this._playLocal("promote", () => {
      this._quietWoodFallback({ freq: 880, duration: 0.022, gainPeak: 0.15, delay: 0 });
      this._quietWoodFallback({ freq: 1180, duration: 0.024, gainPeak: 0.16, delay: 0.05 });
    }, { volume: 0.95 });
  }

  playSuccess() {
    this._playLocal("success", () => {
      this._quietWoodFallback({ freq: 760, duration: 0.022, gainPeak: 0.12 });
    }, { volume: 0.8 });
  }

  playError() {
    this._playLocal("error", () => {
      this._quietWoodFallback({ freq: 380, duration: 0.026, gainPeak: 0.14 });
    }, { volume: 0.75 });
  }

  playForMove(moveObj) {
    if (!moveObj) return this.playMove();
    if (moveObj.san && (moveObj.san.includes("+") || moveObj.san.includes("#"))) {
      return this.playCheck();
    }
    if (moveObj.promotion || (moveObj.san && moveObj.san.includes("="))) {
      return this.playPromote();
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
