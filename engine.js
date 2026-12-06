/**
 * engine.js — Single-threaded Stockfish.js Web Worker wrapper (GitHub Pages compatible, no COOP/COEP)
 * - MultiPV 2 analysis with deterministic resetForNewGame() (ucinewgame + Clear Hash + isready)
 * - Chess.com-calibrated Win% curve, 10 move categories (incl. brilliant, great, miss)
 * - Volatility-weighted accuracy & error-rate calibrated estimated game rating
 */

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];

export function cpToWinPercent(cp, mate = null) {
  if (mate !== null && mate !== undefined) {
    const isWhiteWin = mate === 0 ? cp > 0 : mate > 0;
    return isWhiteWin ? 100 : 0;
  }
  const clamped = Math.max(-10000, Math.min(10000, cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

export function winDropToAccuracy(winLoss) {
  const loss = Math.max(0, winLoss);
  const raw = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

function parseFenMap(fen) {
  const map = new Map();
  const rows = (fen || "").split(" ")[0].split("/");
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r] || "") {
      if (ch >= "1" && ch <= "8") {
        f += Number(ch);
      } else {
        const color = ch === ch.toUpperCase() ? "w" : "b";
        const type = ch.toLowerCase();
        map.set(FILES[f] + RANKS[r], { color, type, val: PIECE_VALUES[type] || 0 });
        f++;
      }
    }
  }
  return map;
}

function materialDiff(boardMap, color) {
  let diff = 0;
  for (const p of boardMap.values()) {
    diff += p.color === color ? p.val : -p.val;
  }
  return diff;
}

function applyUciOnMap(boardMap, uci) {
  if (!uci || uci.length < 4) return null;
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promo = uci[4] ? uci[4].toLowerCase() : null;
  const moving = boardMap.get(from);
  if (!moving) return null;
  const captured = boardMap.get(to) || null;
  boardMap.delete(from);
  const nextType = promo && PIECE_VALUES[promo] ? promo : moving.type;
  boardMap.set(to, { color: moving.color, type: nextType, val: PIECE_VALUES[nextType] || 0 });
  return { moving, captured, from, to };
}

/**
 * Detect whether the played move sacrifices material (either immediately or on the opponent's best reply PV)
 */
function detectMaterialSacrifice({ prevFen, curFen, mover, moveTo, replyPv }) {
  if (!prevFen || !curFen) return false;
  const beforeMap = parseFenMap(prevFen);
  const afterMap = parseFenMap(curFen);
  const matBefore = materialDiff(beforeMap, mover);
  const matAfter = materialDiff(afterMap, mover);

  // Immediate material drop (rare, e.g. underpromotion)
  if (matAfter <= matBefore - 2) return true;

  if (!Array.isArray(replyPv) || !replyPv.length) return false;

  const simMap = new Map(afterMap);
  const reply1 = applyUciOnMap(simMap, replyPv[0]);
  if (!reply1) return false;

  const matAfterReply1 = materialDiff(simMap, mover);
  const reply2 = replyPv[1] ? applyUciOnMap(simMap, replyPv[1]) : null;
  const matAfterReply2 = materialDiff(simMap, mover);

  // Opponent's best reply captures material and mover does not immediately win it back
  if (matAfterReply1 <= matBefore - 2 && matAfterReply2 <= matBefore - 2) {
    return true;
  }

  // Mover placed a minor/major piece (val >= 3) en prise and opponent's best reply takes it with net loss
  if (reply1.captured && reply1.captured.color === mover && reply1.captured.val >= 3) {
    if (reply1.to === moveTo && matAfterReply2 < matBefore) {
      return true;
    }
  }

  return false;
}

export function classifyMove({ winLoss, winBefore = 50, winAfter = 50, pvGap = 0, isSacrifice = false, isBest, isBook }) {
  if (isBook) return "book";

  // Brilliant (!!): best or nearly best, non-trivial position, still good after, and sacrifices material
  if (winLoss <= 1.5 && winBefore <= 85 && winAfter >= 45 && isSacrifice) {
    return "brilliant";
  }

  // Great (!): matches best move when the gap to the 2nd-best move (MultiPV 2) is >= 15% Win%
  if ((isBest || winLoss <= 0.5) && pvGap >= 15.0) {
    return "great";
  }

  if (isBest || winLoss <= 0.6) return "best";
  if (winLoss <= 2.5) return "excellent";
  if (winLoss <= 6.0) return "good";
  if (winLoss <= 12.0) return "inaccuracy";

  // Miss (✕): had a strong chance (>=65%), lost >=18% Win%, yet position isn't lost (>=35%)
  if (winBefore >= 65 && winLoss >= 18.0 && winAfter >= 35) {
    return "miss";
  }

  // In an already hopeless position (<12% chances), avoid stacking extra blunders
  if (winLoss <= 25.0 || winBefore < 12) return "mistake";
  return "blunder";
}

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

    const criticality = 0.25 + 0.75 * Math.sin((winBefore / 100) * Math.PI);
    const dropRatio = (100 - acc) / 100;
    const dropBoost = 1 + 1.25 * dropRatio * dropRatio;
    const weight = criticality * dropBoost;

    weightedSum += acc * weight;
    weightTotal += weight;
    invSum += weight / Math.max(12, acc);

    if (winLoss > 12.0) {
      badStreak++;
      if (badStreak >= 2) streakPenalty += 0.65;
    } else {
      badStreak = 0;
    }
  }

  const weightedMean = weightedSum / weightTotal;
  const weightedHarmonic = weightTotal / invSum;
  const combined = 0.60 * weightedMean + 0.40 * weightedHarmonic - Math.min(5.0, streakPenalty);
  return Number(Math.max(0, Math.min(100, combined)).toFixed(1));
}

export function estimateGameRating({ accuracy, myElo = null, oppElo = null, mistakes = 0, misses = 0, blunders = 0, totalMoves = 1 }) {
  const validMy = Number.isFinite(myElo) && myElo > 100 ? myElo : null;
  const validOpp = Number.isFinite(oppElo) && oppElo > 100 ? oppElo : null;

  let baseElo = 1000;
  if (validMy !== null && validOpp !== null) {
    baseElo = 0.5 * (validMy + validOpp);
  } else if (validMy !== null) {
    baseElo = validMy;
  } else if (validOpp !== null) {
    baseElo = validOpp;
  }

  const errorRate = (mistakes + misses * 1.2 + blunders * 1.8) / Math.max(8, totalMoves);
  const perfDelta = Math.max(-500, Math.min(850, (accuracy - 63) * 23));
  const errorPenalty = Math.min(550, errorRate * 1350);

  const rawRating = baseElo + perfDelta - errorPenalty;
  const clampedStep = Math.max(4, Math.min(60, rawRating / 50));
  return Math.round(clampedStep) * 50;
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
    this.mode = "uninitialized";
    this._currentResolve = null;
    this._readyResolve = null;
    this._pvMap = { 1: null, 2: null };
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
          worker.postMessage("setoption name MultiPV value 2");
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

    if (line.includes("readyok") && this._readyResolve) {
      const resolve = this._readyResolve;
      this._readyResolve = null;
      resolve();
      return;
    }

    if (line.startsWith("info ") && line.includes(" score ")) {
      const depthMatch = line.match(/\bdepth (\d+)/);
      const multipvMatch = line.match(/\bmultipv (\d+)/);
      const cpMatch = line.match(/\bscore cp (-?\d+)/);
      const mateMatch = line.match(/\bscore mate (-?\d+)/);
      const pvMatch = line.match(/\bpv (.+)$/);
      const isBound = /\b(upperbound|lowerbound)\b/.test(line);

      const pvIdx = multipvMatch ? Number(multipvMatch[1]) : 1;
      if (pvIdx === 1 || pvIdx === 2) {
        const depth = depthMatch ? Number(depthMatch[1]) : 0;
        const prev = this._pvMap[pvIdx];
        // Keep highest-depth exact score; allow bound only if no exact score at same depth
        if (!prev || depth > prev.depth || (depth === prev.depth && (!isBound || prev.isBound))) {
          this._pvMap[pvIdx] = {
            depth,
            isBound,
            cp: cpMatch ? Number(cpMatch[1]) : null,
            mate: mateMatch ? Number(mateMatch[1]) : null,
            pv: pvMatch ? pvMatch[1].trim().split(/\s+/) : [],
          };
        }
      }
    }

    if (line.startsWith("bestmove ") && this._currentResolve) {
      const rawBest = line.split(/\s+/)[1] || null;
      const isNone = !rawBest || rawBest === "(none)" || rawBest === "0000";
      const bestUci = isNone ? null : rawBest;
      const pv1 = this._pvMap[1];
      const pv2 = this._pvMap[2];

      const result = {
        bestUci,
        isNone,
        cp: pv1?.cp ?? null,
        mate: pv1?.mate ?? null,
        pv: pv1?.pv ?? (bestUci ? [bestUci] : []),
        pv2: pv2 ? { cp: pv2.cp, mate: pv2.mate, pv: pv2.pv } : null,
      };
      const resolve = this._currentResolve;
      this._currentResolve = null;
      resolve(result);
    }
  }

  _normalizeScore(cp, mate, turn) {
    const sign = turn === "w" ? 1 : -1;
    let cpWhite = 0;
    let mateWhite = null;

    if (mate !== null && mate !== undefined) {
      if (mate === 0) {
        cpWhite = turn === "b" ? 1500 : -1500;
        mateWhite = 0;
      } else {
        mateWhite = mate * sign;
        cpWhite = mateWhite > 0 ? 1500 : -1500;
      }
    } else if (cp !== null && cp !== undefined) {
      cpWhite = cp * sign;
    }

    return { cpWhite, mateWhite };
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
        pv2: null,
        source: this.mode === "local-worker" ? "stockfish" : "heuristic-stub",
      };
    }

    if (isStalemate) {
      return {
        cpWhite: 0,
        mateWhite: null,
        bestUci: null,
        pv: [],
        pv2: null,
        source: this.mode === "local-worker" ? "stockfish" : "heuristic-stub",
      };
    }

    if (this.mode === "local-worker" && this.worker) {
      const raw = await new Promise((resolve) => {
        this._pvMap = { 1: null, 2: null };
        this._currentResolve = resolve;
        this.worker.postMessage(`position fen ${fen}`);
        this.worker.postMessage(`go depth ${depth}`);
      });

      let { cpWhite, mateWhite } = this._normalizeScore(raw.cp, raw.mate, turn);

      if (raw.cp === null && raw.mate === null && raw.isNone) {
        if (meta.inCheck || isCheckmate) {
          cpWhite = turn === "b" ? 1500 : -1500;
          mateWhite = 0;
        } else {
          cpWhite = 0;
          mateWhite = null;
        }
      }

      let pv2Norm = null;
      if (raw.pv2 && (raw.pv2.cp !== null || raw.pv2.mate !== null)) {
        const s2 = this._normalizeScore(raw.pv2.cp, raw.pv2.mate, turn);
        pv2Norm = {
          cpWhite: s2.cpWhite,
          mateWhite: s2.mateWhite,
          pv: raw.pv2.pv || [],
        };
      }

      return {
        cpWhite,
        mateWhite,
        bestUci: raw.bestUci,
        pv: raw.pv,
        pv2: pv2Norm,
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
      pv2: null,
      source: "heuristic-stub",
    };
  }

  async resetForNewGame() {
    if (this.mode !== "local-worker" || !this.worker) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._readyResolve === done) {
          this._readyResolve = null;
          resolve();
        }
      }, 4000);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this._readyResolve = done;
      this.worker.postMessage("ucinewgame");
      this.worker.postMessage("setoption name Clear Hash");
      this.worker.postMessage("setoption name MultiPV value 2");
      this.worker.postMessage("isready");
    });
  }

  async analyzeGame(positions, { depth = 12, whiteElo = null, blackElo = null, onProgress = () => {} } = {}) {
    await this.init();
    await this.resetForNewGame();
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
    const makeCounts = () => ({
      brilliant: 0,
      great: 0,
      best: 0,
      excellent: 0,
      good: 0,
      book: 0,
      inaccuracy: 0,
      mistake: 0,
      miss: 0,
      blunder: 0,
    });
    const summary = { w: makeCounts(), b: makeCounts() };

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
      const prevPos = positions[idx - 1];
      const mover = pos.color;

      const winBeforeWhite = cpToWinPercent(prev.cpWhite, prev.mateWhite);
      const winAfterWhite = cpToWinPercent(cur.cpWhite, cur.mateWhite);

      const winBefore = mover === "w" ? winBeforeWhite : 100 - winBeforeWhite;
      const winAfter = mover === "w" ? winAfterWhite : 100 - winAfterWhite;
      const winLoss = Math.max(0, winBefore - winAfter);

      // MultiPV 2 gap (between 1st best move and 2nd best move on the position BEFORE this move)
      let pvGap = 0;
      if (prev.pv2) {
        const winPv2White = cpToWinPercent(prev.pv2.cpWhite, prev.pv2.mateWhite);
        const winPv2 = mover === "w" ? winPv2White : 100 - winPv2White;
        pvGap = Math.max(0, winBefore - winPv2);
      }

      const isBook = idx <= 4 && winLoss <= 3.0;
      const isBest = Boolean(
        (prev.bestUci && prev.bestUci === pos.uci) ||
        (cur.mateWhite === 0 && ((mover === "w" && cur.cpWhite > 0) || (mover === "b" && cur.cpWhite < 0)))
      );

      const isSacrifice = !isBook && winLoss <= 1.5 && winBefore <= 85 && winAfter >= 45
        ? detectMaterialSacrifice({
            prevFen: prevPos.fen,
            curFen: pos.fen,
            mover,
            moveTo: pos.to,
            replyPv: cur.pv,
          })
        : false;

      const classification = classifyMove({
        winLoss,
        winBefore,
        winAfter,
        pvGap,
        isSacrifice,
        isBest,
        isBook,
      });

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
        pvGap: Number(pvGap.toFixed(1)),
        winDrop: Number(winLoss.toFixed(1)),
        moveAcc: Number(moveAcc.toFixed(1)),
        classification,
      };
    });

    const whiteAccuracy = computeGameAccuracy(whiteEntries.length ? whiteEntries : whiteAllEntries);
    const blackAccuracy = computeGameAccuracy(blackEntries.length ? blackEntries : blackAllEntries);

    const parsedWhiteElo = whiteElo ? Number(whiteElo) : null;
    const parsedBlackElo = blackElo ? Number(blackElo) : null;

    const whiteEstRating = estimateGameRating({
      accuracy: whiteAccuracy,
      myElo: parsedWhiteElo,
      oppElo: parsedBlackElo,
      mistakes: summary.w.mistake,
      misses: summary.w.miss,
      blunders: summary.w.blunder,
      totalMoves: whiteAllEntries.length,
    });

    const blackEstRating = estimateGameRating({
      accuracy: blackAccuracy,
      myElo: parsedBlackElo,
      oppElo: parsedWhiteElo,
      mistakes: summary.b.mistake,
      misses: summary.b.miss,
      blunders: summary.b.blunder,
      totalMoves: blackAllEntries.length,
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
