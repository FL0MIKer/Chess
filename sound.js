/**
 * sound.js — Lightweight tactile chess sounds via Web Audio API (zero audio files)
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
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

  _tone({ freqStart, freqEnd, duration, gainPeak = 0.22, type = "triangle", delay = 0 }) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  playMove() {
    this._tone({ freqStart: 240, freqEnd: 115, duration: 0.055, gainPeak: 0.2, type: "triangle" });
  }

  playCapture() {
    this._tone({ freqStart: 320, freqEnd: 85, duration: 0.085, gainPeak: 0.28, type: "sawtooth" });
    this._tone({ freqStart: 150, freqEnd: 70, duration: 0.06, gainPeak: 0.16, type: "triangle", delay: 0.015 });
  }

  playCheck() {
    this._tone({ freqStart: 620, freqEnd: 460, duration: 0.11, gainPeak: 0.22, type: "sine" });
    this._tone({ freqStart: 880, freqEnd: 660, duration: 0.12, gainPeak: 0.15, type: "triangle", delay: 0.03 });
  }

  playCastle() {
    this._tone({ freqStart: 240, freqEnd: 120, duration: 0.05, gainPeak: 0.2, type: "triangle", delay: 0 });
    this._tone({ freqStart: 270, freqEnd: 135, duration: 0.055, gainPeak: 0.2, type: "triangle", delay: 0.075 });
  }

  playSuccess() {
    this._tone({ freqStart: 523, freqEnd: 523, duration: 0.09, gainPeak: 0.16, type: "sine", delay: 0 });
    this._tone({ freqStart: 659, freqEnd: 659, duration: 0.12, gainPeak: 0.18, type: "sine", delay: 0.08 });
  }

  playError() {
    this._tone({ freqStart: 190, freqEnd: 120, duration: 0.14, gainPeak: 0.22, type: "sawtooth" });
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
