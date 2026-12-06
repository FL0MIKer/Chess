/**
 * engine.js — Single-threaded Stockfish.js Web Worker wrapper (GitHub Pages compatible, no COOP/COEP)
 * - Chess.com-style Win% logistic curve & move classification thresholds
 * - CAPS2-style volatility-weighted accuracy (equal/sharp positions weigh more, clustered errors penalized)
 * - Wider Estimated Game Rating (+400..+650 on clean wins, down to 150..300 on collapses)
 */

/**
 * Convert centipawns / mate (from White's perspective) to Win% [0..100]
 */
export function cpToWinPercent(cp, mate = null) {
  if (mate !== null && mate !== undefined) {
    const isWhiteWin = mate === 0 ? cp > 0 : mate > 0;
    return isWhiteWin ? 100 : 0;
  }
  const clamped = Math.max(-10000, Math.min(10000, cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Convert Win% loss of the moving side into per-move accuracy [0..100]
 */
export function winDropToAccuracy(winLoss) {
  const loss = Math.max(0, winLoss);
  const raw = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

/**
 * Classify a move strictly by Win% loss (Chess.com-calibrated thresholds)
 */
export function classifyMove({ winLoss, isBest, isBook }) {
  if (isBook) return "book";
  if (isBest || winLoss <= 0.5) return "best";
  if (winLoss <= 2.0) return "excellent";
  if (winLoss <= 5.0) return "good";
  if (winLoss <= 10.0) return "inaccuracy";
  if (winLoss <= 20.0) return "mistake";
  return "blunder";
}

/**
 * CAPS2-style volatility-weighted game accuracy:
 * - Moves in equal/sharp positions (winBefore ~ 50%) carry higher weight than
 *   inaccuracies in already hopeless (<10%) or completely won (>90%) positions.
 * - Sharp drops and consecutive/clustered mistakes & blunders carry extra penalty,
 *   producing clear separation between accurate and error-prone players.
 */
export function computeGameAccuracy(moveEntries) {
  if (!moveEntries || !moveEntries.length) return 0;

  let weightedSum = 0;
  let weightTotal = 0;
  let invSum = 0;
  let badStreak = 0;
  let streakPenalty = 0;

  for (const entry of moveEntries) {
    const acc = Math.max(0, Math.min(100, typeof entry === "number" ? entry : entry.acc));
    const winBefore = typeof entry === "number" ? 50 : Math.max(0, Math.min(100, entry.winBefore ?? 50));
    const winLoss = typeof entry === "number" ? 0 : Math.max(0, entry.winLoss ?? 0);

    // Volatility/criticality weight: 1.0 at 50% (sharp/equal), 0.30 at 0%/100% (decided)
    const criticality = 0.30 + 0.70 * Math.sin((winBefore / 100) * Math.PI);
    const dropRatio = (100 - acc) / 100;
    const dropBoost = 1 + 1.4 * dropRatio * dropRatio;
    const weight = criticality * dropBoost;

    weightedSum += acc * weight;
    weightTotal += weight;
    invSum += weight / Math.max(10, acc);

    // Extra penalty for a series of mistakes/blunders
    if (winLoss > 10.0) {
      badStreak++;
      if (badStreak >= 2) {
        streakPenalty += 0.75;
      }
    } else {
      badStreak = 0;
    }
  }

  const weightedMean = weightedSum / weightTotal;
  const weightedHarmonic = weightTotal / invSum;
  const combined = 0.55 * weightedMean + 0.45 * weightedHarmonic - Math.min(6.0, streakPenalty);
  return Number(Math.max(0, Math.min(100, combined)).toFixed(1));
}

/**
 * Wider Chess.com-style estimated game rating (rounded to nearest 50).
 * Anchors to average game Elo when WhiteElo/BlackElo exist in PGN; otherwise anchors at 1000.
 * Clean play can rise +400..+650 above base; collapses can drop down to 150..300.
 */
export function estimateGameRating({ accuracy, blunders = 0, mistakes = 0, myElo = null, oppElo = null, outcome = null }) {
  const validMy = Number.isFinite(myElo) && myElo > 100 ? myElo : null;
  const validOpp = Number.isFinite(oppElo) && oppElo > 100 ? oppElo : null;
  const hasElo = validMy !== null || validOpp !== null;

  let base = 1000;
  if (validMy !== null && validOpp !== null) {
    base = 0.5 * (validMy + validOpp);
  } else if (validMy !== null) {
    base = validMy;
  } else if (validOpp !== null) {
    base = validOpp;
  }

  const expectedAcc = Math.max(64, Math.min(92, 62 + base / 85));
  const outcomeShift = outcome === "win" ? 200 : outcome === "loss" ? -220 : 0;

  let raw;
  let clamped;
  if (hasElo) {
    raw = base + (accuracy - expectedAcc) * 26 - blunders * 45 - mistakes * 18 + outcomeShift;
    const lowCap = Math.max(150, base - 600);
    const highCap = Math.min(3000, base + 700);
    clamped = Math.max(lowCap, Math.min(highCap, raw));
  } else {
    raw = 1000 + (accuracy - 75) * 24 - blunders * 65 - mistakes * 20 + outcomeShift;
    clamped = Math.max(150, Math.min(2800, raw));
  }

  return Math.round(clamped / 50) * 50;
}

export function formatEval(cp, mate = null) {
  if (mate !== null && mate !== undefined) {
    const isWhiteAdv = mate === 0 ? cp >= 0 : mate > 0;
    return (isWhiteAdv ? "+M" : "-M") + Math.abs(mate);
  }
  const pawns = cp / 100;
  const sign = pawns > 0 ? "+" : "";
  return `${sign}${pawns.toFixed(2)}`;
}

export class StockfishEngine {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.mode = "uninitialized"; // 'local-worker' | 'fallback-heuristic'
    this._currentResolve = null;
    this._latestInfo = null;
  }

  async init() {
    if (this.ready) return this.mode;

    const candidates = [
      "./lib/stockfish-16.1-lite-single.js",
      "./lib/stockfish.js",
    ];

    for (const path of candidates) {
      try {
        const res = await fetch(path, { method: "HEAD" });
        if (!res.ok) continue;

        await this._spawnWorker(path);
        this.mode = "local-worker";
        this.ready = true;
        return this.mode;
      } catch {
        // Try next candidate
      }
    }

    this.mode = "fallback-heuristic";
    this.ready = true;
    return this.mode;
  }

  _spawnWorker(scriptPath) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(scriptPath);
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(new Error("Stockfish init timeout"));
      }, 25000);

      worker.onmessage = (e) => {
        const line = typeof e.data === "string" ? e.data : String(e.data || "");
        if (line.includes("uciok")) {
          worker.postMessage("isready");
        } else if (line.includes("readyok")) {
          clearTimeout(timeout);
          this.worker = worker;
          worker.onmessage = (ev) => this._handleMessage(ev.data);
          resolve();
        }
      };

      worker.onerror = (err) => {
        clearTimeout(timeout);
        worker.terminate();
        reject(err);
      };

      worker.postMessage("uci");
    });
  }

  _handleMessage(raw) {
    const line = typeof raw === "string" ? raw : String(raw || "");

    if (line.startsWith("info ") && line.includes(" score ")) {
      const depthMatch = line.match(/\bdepth (\d+)/);
      const cpMatch = line.match(/\bscore cp (-?\d+)/);
      const mateMatch = line.match(/\bscore mate (-?\d+)/);
      const pvMatch = line.match(/\bpv (.+)$/);

      this._latestInfo = {
        depth: depthMatch ? Number(depthMatch[1]) : 0,
        cp: cpMatch ? Number(cpMatch[1]) : null,
        mate: mateMatch ? Number(mateMatch[1]) : null,
        pv: pvMatch ? pvMatch[1].trim().split(/\s+/) : [],
      };
    }

    if (line.startsWith("bestmove ") && this._currentResolve) {
      const rawBest = line.split(/\s+/)[1] || null;
      const isNone = !rawBest || rawBest === "(none)" || rawBest === "0000";
      const bestUci = isNone ? null : rawBest;
      const result = {
        bestUci,
        isNone,
        cp: this._latestInfo?.cp ?? null,
        mate: this._latestInfo?.mate ?? null,
        pv: this._latestInfo?.pv ?? (bestUci ? [bestUci] : []),
      };
      const resolve = this._currentResolve;
      this._currentResolve = null;
      resolve(result);
    }
  }

  async evaluateFen(fen, depth = 12, meta = {}) {
    await this.init();
    const turn = fen.split(" ")[1] || "w";
    const isCheckmate = Boolean(meta.isCheckmate || (meta.san && meta.san.endsWith("#")));
    const isStalemate = Boolean(meta.isStalemate);

    if (isCheckmate) {
      return {
        cpWhite: turn === "b" ? 1500 : -1500,
        mateWhite: 0,
        bestUci: null,
        pv: [],
        source: this.mode === "local-worker" ? "stockfish" : "heuristic-stub",
      };
    }

    if (isStalemate) {
      return {
        cpWhite: 0,
        mateWhite: null,
        bestUci: null,
        pv: [],
        source: this.mode === "local-worker" ? "stockfish" : "heuristic-stub",
      };
    }

    if (this.mode === "local-worker" && this.worker) {
      const raw = await new Promise((resolve) => {
        this._latestInfo = null;
        this._currentResolve = resolve;
        this.worker.postMessage(`position fen ${fen}`);
        this.worker.postMessage(`go depth ${depth}`);
      });

      const sign = turn === "w" ? 1 : -1;
      let cpWhite = 0;
      let mateWhite = null;

      if (raw.mate !== null) {
        if (raw.mate === 0) {
          cpWhite = turn === "b" ? 1500 : -1500;
          mateWhite = 0;
        } else {
          mateWhite = raw.mate * sign;
          cpWhite = mateWhite > 0 ? 1500 : -1500;
        }
      } else if (raw.cp !== null) {
        cpWhite = raw.cp * sign;
      } else if (raw.isNone) {
        if (meta.inCheck || isCheckmate) {
          cpWhite = turn === "b" ? 1500 : -1500;
          mateWhite = 0;
        } else {
          cpWhite = 0;
          mateWhite = null;
        }
      }

      return {
        cpWhite,
        mateWhite,
        bestUci: raw.bestUci,
        pv: raw.pv,
        source: "stockfish",
      };
    }

    return this._heuristicEval(fen);
  }

  _heuristicEval(fen) {
    const weights = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
    const board = fen.split(" ")[0];
    let cpWhite = 0;
    for (const ch of board) {
      const low = ch.toLowerCase();
      if (weights[low]) {
        cpWhite += ch === ch.toUpperCase() ? weights[low] : -weights[low];
      }
    }
    return {
      cpWhite,
      mateWhite: null,
      bestUci: null,
      pv: [],
      source: "heuristic-stub",
    };
  }

  async analyzeGame(positions, { depth = 12, whiteElo = null, blackElo = null, result = null, onProgress = () => {} } = {}) {
    await this.init();
    const evals = [];

    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      const ev = await this.evaluateFen(pos.fen, depth, {
        isCheckmate: pos.isCheckmate,
        isStalemate: pos.isStalemate,
        inCheck: pos.inCheck,
        san: pos.san,
      });
      evals.push(ev);
      onProgress(Math.round(((i + 1) / positions.length) * 100), i + 1, positions.length);
    }

    const whiteEntries = [];
    const blackEntries = [];
    const whiteAllEntries = [];
    const blackAllEntries = [];
    const summary = {
      w: { best: 0, excellent: 0, good: 0, book: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
      b: { best: 0, excellent: 0, good: 0, book: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
    };

    const analyzedMoves = positions.map((pos, idx) => {
      const cur = evals[idx];
      if (idx === 0) {
        return {
          ...pos,
          evalCp: cur.cpWhite,
          evalMate: cur.mateWhite,
          bestUci: cur.bestUci,
          pv: cur.pv,
          classification: null,
        };
      }

      const prev = evals[idx - 1];
      const mover = pos.color; // 'w' or 'b'

      const winBeforeWhite = cpToWinPercent(prev.cpWhite, prev.mateWhite);
      const winAfterWhite = cpToWinPercent(cur.cpWhite, cur.mateWhite);

      const winBefore = mover === "w" ? winBeforeWhite : 100 - winBeforeWhite;
      const winAfter = mover === "w" ? winAfterWhite : 100 - winAfterWhite;
      const winLoss = Math.max(0, winBefore - winAfter);

      const isBook = idx <= 4 && winLoss <= 3.0;
      const isBest = Boolean(
        (prev.bestUci && prev.bestUci === pos.uci) ||
        (cur.mateWhite === 0 && ((mover === "w" && cur.cpWhite > 0) || (mover === "b" && cur.cpWhite < 0)))
      );
      const classification = classifyMove({ winLoss, isBest, isBook });
      const moveAcc = winDropToAccuracy(winLoss);
      const entry = { acc: moveAcc, winBefore, winLoss, classification };

      if (mover === "w") {
        whiteAllEntries.push(entry);
        if (!isBook) whiteEntries.push(entry);
      } else {
        blackAllEntries.push(entry);
        if (!isBook) blackEntries.push(entry);
      }

      if (summary[mover][classification] !== undefined) {
        summary[mover][classification]++;
      }

      return {
        ...pos,
        evalCp: cur.cpWhite,
        evalMate: cur.mateWhite,
        evalBeforeCp: prev.cpWhite,
        evalBeforeMate: prev.mateWhite,
        bestUci: prev.bestUci,
        punishmentPv: cur.pv,
        bestPv: prev.pv,
        winDrop: Number(winLoss.toFixed(1)),
        moveAcc: Number(moveAcc.toFixed(1)),
        classification,
      };
    });

    const whiteAccuracy = computeGameAccuracy(whiteEntries.length ? whiteEntries : whiteAllEntries);
    const blackAccuracy = computeGameAccuracy(blackEntries.length ? blackEntries : blackAllEntries);

    let whiteOutcome = null;
    let blackOutcome = null;
    if (result === "1-0") {
      whiteOutcome = "win";
      blackOutcome = "loss";
    } else if (result === "0-1") {
      whiteOutcome = "loss";
      blackOutcome = "win";
    } else if (result === "1/2-1/2") {
      whiteOutcome = "draw";
      blackOutcome = "draw";
    } else {
      const last = analyzedMoves[analyzedMoves.length - 1];
      if (last?.isCheckmate) {
        whiteOutcome = last.color === "w" ? "win" : "loss";
        blackOutcome = last.color === "b" ? "win" : "loss";
      } else if (last?.isStalemate) {
        whiteOutcome = "draw";
        blackOutcome = "draw";
      }
    }

    const parsedWhiteElo = whiteElo ? Number(whiteElo) : null;
    const parsedBlackElo = blackElo ? Number(blackElo) : null;

    const whiteEstRating = estimateGameRating({
      accuracy: whiteAccuracy,
      blunders: summary.w.blunder,
      mistakes: summary.w.mistake,
      myElo: parsedWhiteElo,
      oppElo: parsedBlackElo,
      outcome: whiteOutcome,
    });

    const blackEstRating = estimateGameRating({
      accuracy: blackAccuracy,
      blunders: summary.b.blunder,
      mistakes: summary.b.mistake,
      myElo: parsedBlackElo,
      oppElo: parsedWhiteElo,
      outcome: blackOutcome,
    });

    return {
      engineMode: this.mode,
      moves: analyzedMoves,
      whiteAccuracy,
      blackAccuracy,
      whiteEstRating,
      blackEstRating,
      summary,
    };
  }
}

export const engine = new StockfishEngine();
