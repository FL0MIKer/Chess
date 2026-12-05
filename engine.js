/**
 * engine.js — Single-threaded Stockfish.js Web Worker wrapper (GitHub Pages compatible, no COOP/COEP)
 * Includes Win% conversion, terminal checkmate/stalemate handling, Chess.com-style move classification, and accuracy math.
 */

/**
 * Convert centipawns (from White's perspective) to Win% [0..100]
 */
export function cpToWinPercent(cp) {
  const clamped = Math.max(-1500, Math.min(1500, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Convert Win% drop of the moving side into move accuracy [0..100]
 */
export function winDropToAccuracy(winDrop) {
  const drop = Math.max(0, winDrop);
  const raw = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

/**
 * Classify a move by Win% drop and whether it matched the engine's top choice
 */
export function classifyMove({ winDrop, isBest, isBook }) {
  if (isBook) return "book";
  if (isBest || winDrop <= 1.2) return "best";
  if (winDrop <= 3.5) return "excellent";
  if (winDrop <= 6.5) return "good";
  if (winDrop <= 11.5) return "inaccuracy";
  if (winDrop <= 20) return "mistake";
  return "blunder";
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

    // Try loading local single-threaded Stockfish build in ./lib/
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

    // Graceful fallback so UI/review skeleton stays fully testable before Stockfish files are added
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

  /**
   * Evaluate a single FEN position.
   * Returns score normalized to WHITE's perspective.
   * Handles terminal positions (checkmate -> ±M0 / ±1500 for winner, stalemate -> 0).
   */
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
          // Side to move is checkmated -> opposite side won
          cpWhite = turn === "b" ? 1500 : -1500;
          mateWhite = 0;
        } else {
          mateWhite = raw.mate * sign;
          cpWhite = mateWhite > 0 ? 1500 : -1500;
        }
      } else if (raw.cp !== null) {
        cpWhite = raw.cp * sign;
      } else if (raw.isNone) {
        // Terminal position where Stockfish returned bestmove (none) without a score line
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

    // Material-based fallback when Stockfish binary is not yet placed in /lib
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

  /**
   * Analyze a full sequence of positions (array of { fen, san, uci, color, isCheckmate, isStalemate, inCheck })
   */
  async analyzeGame(positions, { depth = 12, onProgress = () => {} } = {}) {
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

    const whiteAccs = [];
    const blackAccs = [];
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
      const winBeforeWhite = cpToWinPercent(prev.cpWhite);
      const winAfterWhite = cpToWinPercent(cur.cpWhite);

      const winBeforeMover = mover === "w" ? winBeforeWhite : 100 - winBeforeWhite;
      const winAfterMover = mover === "w" ? winAfterWhite : 100 - winAfterWhite;
      const winDrop = Math.max(0, winBeforeMover - winAfterMover);

      const isBook = idx <= 4 && winDrop <= 3;
      const isBest = Boolean(
        (prev.bestUci && prev.bestUci === pos.uci) ||
        (cur.mateWhite === 0 && ((mover === "w" && cur.cpWhite > 0) || (mover === "b" && cur.cpWhite < 0)))
      );
      const classification = classifyMove({ winDrop, isBest, isBook });
      const acc = winDropToAccuracy(winDrop);

      if (mover === "w") whiteAccs.push(acc);
      else blackAccs.push(acc);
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
        winDrop: Number(winDrop.toFixed(1)),
        classification,
      };
    });

    const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : 0);
    const whiteAccuracy = avg(whiteAccs);
    const blackAccuracy = avg(blackAccs);

    const estRating = (acc) => Math.round(Math.max(250, Math.min(2600, 200 + acc * 21)));

    return {
      engineMode: this.mode,
      moves: analyzedMoves,
      whiteAccuracy,
      blackAccuracy,
      whiteEstRating: estRating(whiteAccuracy),
      blackEstRating: estRating(blackAccuracy),
      summary,
    };
  }
}

export const engine = new StockfishEngine();
