/**
 * sound.js — Local ./sounds/ .mp3 playback with case-variant probing (move.mp3 / Move.mp3)
 * Uses Audio + cloneNode() for instant overlapping playback.
 * Quiet Web Audio synthesis is used ONLY as a last-resort fallback if local files are missing.
 */

const SOUND_CANDIDATES = {
  move:    ["./sounds/move.mp3", "./sounds/Move.mp3"],
  capture: ["./sounds/capture.mp3", "./sounds/Capture.mp3"],
  check:   ["./sounds/check.mp3", "./sounds/Check.mp3", "./sounds/move.mp3", "./sounds/Move.mp3"],
  castle:  ["./sounds/castle.mp3", "./sounds/Castle.mp3", "./sounds/move.mp3", "./sounds/Move.mp3"],
  promote: ["./sounds/promote.mp3", "./sounds/Promote.mp3", "./sounds/move.mp3", "./sounds/Move.mp3"],
  success: ["./sounds/confirmation.mp3", "./sounds/Confirmation.mp3", "./sounds/move.mp3", "./sounds/Move.mp3"],
  error:   ["./sounds/error.mp3", "./sounds/Error.mp3", "./sounds/capture.mp3", "./sounds/Capture.mp3"],
};

class SoundEngine {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this.noiseBuffer = null;
    this.templates = new Map();     // key -> HTMLAudioElement | null
    this.resolving = new Map();     // key -> Promise<HTMLAudioElement|null>
    this.urlOkCache = new Map();    // url -> boolean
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

  async _checkUrlExists(url) {
    if (this.urlOkCache.has(url)) return this.urlOkCache.get(url);
    try {
      const res = await fetch(url, { method: "HEAD" });
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      const ok = res.ok && !ct.includes("text/html");
      this.urlOkCache.set(url, ok);
      return ok;
    } catch {
      this.urlOkCache.set(url, false);
      return false;
    }
  }

  _resolveTemplate(key) {
    if (this.templates.has(key)) return Promise.resolve(this.templates.get(key));
    if (this.resolving.has(key)) return this.resolving.get(key);

    const candidates = SOUND_CANDIDATES[key];
    if (!candidates || typeof Audio === "undefined") {
      this.templates.set(key, null);
      return Promise.resolve(null);
    }

    const p = (async () => {
      for (const url of candidates) {
        const ok = await this._checkUrlExists(url);
        if (ok) {
          const tpl = new Audio(url);
          tpl.preload = "auto";
          this.templates.set(key, tpl);
          return tpl;
        }
      }
      this.templates.set(key, null);
      return null;
    })().finally(() => {
      this.resolving.delete(key);
    });

    this.resolving.set(key, p);
    return p;
  }

  preload() {
    if (!this.enabled || this._preloaded || typeof Audio === "undefined") return;
    this._preloaded = true;
    Object.keys(SOUND_CANDIDATES).forEach((k) => {
      this._resolveTemplate(k);
    });
  }

  _playLocal(key, fallbackFn, { volume = 0.9 } = {}) {
    if (!this.enabled) return;

    const cached = this.templates.get(key);
    if (cached) {
      this._playClone(cached, volume, fallbackFn);
      return;
    }

    if (this.templates.has(key) && cached === null) {
      if (fallbackFn) fallbackFn();
      return;
    }

    // First call before preload finished: resolve now and play immediately
    this._resolveTemplate(key).then((tpl) => {
      if (!this.enabled) return;
      if (tpl) {
        this._playClone(tpl, volume, fallbackFn);
      } else if (fallbackFn) {
        fallbackFn();
      }
    });
  }

  _playClone(tpl, volume, fallbackFn) {
    try {
      const node = tpl.cloneNode();
      node.volume = volume;
      const playPromise = node.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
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
