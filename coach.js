/**
 * coach.js — Strictly Hybrid AI Coach + Smart Offline Positional/Tactical Coach
 * - Offline analyzer inspects positions before/after the move, bestSan, and punishmentPvSan[0]
 *   via chess.js to produce 2–3 concrete, natural Russian sentences naming real pieces and squares.
 * - Online Gemini API receives exact Stockfish facts (FEN, played move, best move, eval, SAN PV lines)
 *   and translates them into 2–3 clear Russian sentences.
 */

import { formatEval } from "./engine.js";
import { formatSanHtml, escapeHtml } from "./board.js";

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";
const PREFERRED_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];
const FALLBACK_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];
const REQUEST_TIMEOUT_MS = 30000;
const DISCOVERY_TIMEOUT_MS = 12000;

// Cache discovered available models per (baseUrl + apiKey)
const modelListCache = new Map();

export function clearCoachModelCache() {
  modelListCache.clear();
}

/**
 * Strip raw Markdown syntax (`Qe7`, **bold**, *italic*, headings, bullets) into clean plain text.
 */
export function stripMarkdown(rawText) {
  if (!rawText) return "";
  let s = String(rawText);
  // Unwrap fenced code blocks
  s = s.replace(/```[a-zA-Z0-9_-]*\r?\n?([\s\S]*?)```/g, "$1");
  // Unwrap inline code backticks (`Qe7` -> Qe7)
  s = s.replace(/`+([^`]*)`+/g, "$1");
  // Convert Markdown links [label](url) -> label
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // Strip Markdown headings at start of lines
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  // Unwrap bold & italic wrappers (***text***, **text**, __text__, *text*, _text_)
  s = s.replace(/\*\*\*([\s\S]*?)\*\*\*/g, "$1");
  s = s.replace(/\*\*([\s\S]*?)\*\*/g, "$1");
  s = s.replace(/__([\s\S]*?)__/g, "$1");
  s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, "$1$2");
  s = s.replace(/(^|[^\w_])_([^_\n]+)_(?!_)/g, "$1$2");
  // Strip list markers at start of lines
  s = s.replace(/^\s*[-*•]\s+/gm, "");
  // Remove any stray leftover backticks or double asterisks
  s = s.replace(/`+/g, "").replace(/\*\*/g, "");
  // Normalize whitespace
  s = s.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

const CLASS_LABELS_RU = {
  brilliant:  "Блестящий ход",
  great:      "Замечательный ход",
  best:       "Лучший ход",
  excellent:  "Отличный ход",
  good:       "Хороший ход",
  book:       "Теоретический ход",
  inaccuracy: "Неточность",
  mistake:    "Ошибка",
  miss:       "Упущенная возможность",
  blunder:    "Зевок",
};

export function getClassificationLabel(cls) {
  return CLASS_LABELS_RU[cls] || "Ход";
}

/* ==========================================================================
   Offline Positional & Tactical Analyzer (chess.js-powered, Chess.com style)
   ========================================================================== */

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];
const PIECE_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const CENTER_SQS = new Set(["d4", "e4", "d5", "e5"]);
const EXTENDED_CENTER_SQS = new Set(["c3", "d3", "e3", "f3", "c4", "d4", "e4", "f4", "c5", "d5", "e5", "f5", "c6", "d6", "e6", "f6"]);

const PIECE_RU = {
  p: { nom: "Пешка",  acc: "пешку",  gen: "пешки",  pron: "её",  verbGo: "идёт" },
  n: { nom: "Конь",   acc: "коня",   gen: "коня",   pron: "его", verbGo: "прыгает" },
  b: { nom: "Слон",   acc: "слона",  gen: "слона",  pron: "его", verbGo: "выходит" },
  r: { nom: "Ладья",  acc: "ладью",  gen: "ладьи",  pron: "её",  verbGo: "переходит" },
  q: { nom: "Ферзь",  acc: "ферзя",  gen: "ферзя",  pron: "его", verbGo: "выходит" },
  k: { nom: "Король", acc: "короля", gen: "короля", pron: "его", verbGo: "отходит" },
};

function sqToRC(sq) {
  if (!sq || sq.length < 2) return null;
  const c = sq.charCodeAt(0) - 97;
  const r = 8 - Number(sq[1]);
  if (r < 0 || r > 7 || c < 0 || c > 7) return null;
  return { r, c };
}

function rcToSq(r, c) {
  if (r < 0 || r > 7 || c < 0 || c > 7) return null;
  return FILES[c] + RANKS[r];
}

function getGrid(chess) {
  return chess.board();
}

function getPieceAt(grid, sq) {
  const pos = sqToRC(sq);
  if (!pos) return null;
  return grid[pos.r][pos.c] || null;
}

/**
 * Find all pieces of `byColor` attacking `targetSq` on an 8x8 chess.js board grid.
 * Returns array sorted ascending by piece value (cheapest attacker first).
 */
function getAttackers(grid, targetSq, byColor) {
  const pos = sqToRC(targetSq);
  if (!pos) return [];
  const { r, c } = pos;
  const attackers = [];

  // 1. Pawns
  const pawnFromR = byColor === "w" ? r + 1 : r - 1;
  if (pawnFromR >= 0 && pawnFromR <= 7) {
    for (const dc of [-1, 1]) {
      const pc = c + dc;
      if (pc >= 0 && pc <= 7) {
        const p = grid[pawnFromR][pc];
        if (p && p.color === byColor && p.type === "p") {
          attackers.push({ square: rcToSq(pawnFromR, pc), type: "p", color: byColor, val: 1 });
        }
      }
    }
  }

  // 2. Knights
  const knightOffsets = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  for (const [dr, dc] of knightOffsets) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
      const p = grid[nr][nc];
      if (p && p.color === byColor && p.type === "n") {
        attackers.push({ square: rcToSq(nr, nc), type: "n", color: byColor, val: 3 });
      }
    }
  }

  // 3. Bishops & Queens (diagonals)
  const diagDirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  for (const [dr, dc] of diagDirs) {
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
      const p = grid[nr][nc];
      if (p) {
        if (p.color === byColor && (p.type === "b" || p.type === "q")) {
          attackers.push({ square: rcToSq(nr, nc), type: p.type, color: byColor, val: PIECE_VAL[p.type] });
        }
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  // 4. Rooks & Queens (orthogonals)
  const orthoDirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dr, dc] of orthoDirs) {
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
      const p = grid[nr][nc];
      if (p) {
        if (p.color === byColor && (p.type === "r" || p.type === "q")) {
          attackers.push({ square: rcToSq(nr, nc), type: p.type, color: byColor, val: PIECE_VAL[p.type] });
        }
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  // 5. King
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
        const p = grid[nr][nc];
        if (p && p.color === byColor && p.type === "k") {
          attackers.push({ square: rcToSq(nr, nc), type: "k", color: byColor, val: 100 });
        }
      }
    }
  }

  attackers.sort((a, b) => a.val - b.val);
  return attackers;
}

/**
 * Squares attacked by the piece currently standing on `fromSq`.
 */
function getAttackedSquaresByPiece(grid, fromSq) {
  const pos = sqToRC(fromSq);
  if (!pos) return [];
  const piece = grid[pos.r][pos.c];
  if (!piece) return [];

  const { r, c } = pos;
  const targets = [];

  if (piece.type === "p") {
    const dr = piece.color === "w" ? -1 : 1;
    for (const dc of [-1, 1]) {
      const sq = rcToSq(r + dr, c + dc);
      if (sq) targets.push(sq);
    }
  } else if (piece.type === "n") {
    for (const [dr, dc] of [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]]) {
      const sq = rcToSq(r + dr, c + dc);
      if (sq) targets.push(sq);
    }
  } else if (piece.type === "k") {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const sq = rcToSq(r + dr, c + dc);
        if (sq) targets.push(sq);
      }
    }
  } else {
    const dirs = [];
    if (piece.type === "b" || piece.type === "q") dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
    if (piece.type === "r" || piece.type === "q") dirs.push([-1, 0], [1, 0], [0, -1], [0, 1]);
    for (const [dr, dc] of dirs) {
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
        targets.push(rcToSq(nr, nc));
        if (grid[nr][nc]) break;
        nr += dr;
        nc += dc;
      }
    }
  }

  return targets;
}

function getEnemyTargetsFromSquare(grid, fromSq, moverColor) {
  const attackedSqs = getAttackedSquaresByPiece(grid, fromSq);
  const enemies = [];
  for (const sq of attackedSqs) {
    const p = getPieceAt(grid, sq);
    if (p && p.color !== moverColor) {
      enemies.push({ square: sq, type: p.type, val: PIECE_VAL[p.type] });
    }
  }
  enemies.sort((a, b) => b.val - a.val);
  return { attackedSqs, enemies };
}

/**
 * Find friendly pieces left undefended or under attack by a cheaper enemy piece.
 */
function findHangingPieces(grid, myColor) {
  const opp = myColor === "w" ? "b" : "w";
  const hanging = [];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = grid[r][c];
      if (!p || p.color !== myColor || p.type === "k") continue;
      const sq = rcToSq(r, c);
      const val = PIECE_VAL[p.type];
      const oppAtk = getAttackers(grid, sq, opp);
      if (!oppAtk.length) continue;

      const myDef = getAttackers(grid, sq, myColor);
      const cheapestOpp = oppAtk[0];

      if (myDef.length === 0) {
        hanging.push({ square: sq, type: p.type, val, reason: "undefended", attacker: cheapestOpp });
      } else if (cheapestOpp.val < val) {
        hanging.push({ square: sq, type: p.type, val, reason: "cheaper", attacker: cheapestOpp });
      } else if (oppAtk.length > myDef.length && val >= 3) {
        hanging.push({ square: sq, type: p.type, val, reason: "overloaded", attacker: cheapestOpp });
      }
    }
  }

  hanging.sort((a, b) => b.val - a.val);
  return hanging;
}

/**
 * Check if a move opens a file for a friendly rook or places a rook on an open/semi-open file.
 */
function checkOpenRookFile(prevGrid, afterGrid, mv) {
  const mover = mv.color;
  const checkFileIsOpenForRook = (fileChar) => {
    const c = fileChar.charCodeAt(0) - 97;
    let hasMyRook = false;
    let myPawns = 0;
    for (let r = 0; r < 8; r++) {
      const p = afterGrid[r][c];
      if (!p) continue;
      if (p.color === mover && p.type === "r") hasMyRook = true;
      if (p.color === mover && p.type === "p") myPawns++;
    }
    return hasMyRook && myPawns === 0;
  };

  if (mv.piece === "r") {
    const c = mv.to.charCodeAt(0) - 97;
    let myPawns = 0;
    let oppPawns = 0;
    for (let r = 0; r < 8; r++) {
      const p = afterGrid[r][c];
      if (p && p.type === "p") {
        if (p.color === mover) myPawns++;
        else oppPawns++;
      }
    }
    if (myPawns === 0) {
      return { kind: oppPawns === 0 ? "open-rook" : "semi-open-rook", file: mv.to[0] };
    }
  }

  if (mv.piece === "p" && mv.from[0] !== mv.to[0]) {
    if (checkFileIsOpenForRook(mv.from[0])) {
      return { kind: "opened-file", file: mv.from[0] };
    }
  }

  return null;
}

function tryPlayMove(chess, sanOrUci) {
  if (!sanOrUci) return null;
  try {
    const mv = chess.move(sanOrUci);
    if (mv) return mv;
  } catch {
    // Try UCI fallback below
  }
  if (typeof sanOrUci === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(sanOrUci)) {
    try {
      return chess.move({
        from: sanOrUci.slice(0, 2),
        to: sanOrUci.slice(2, 4),
        promotion: sanOrUci[4] || "q",
      });
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Analyze a single move (either the played move or bestSan) on a chess.js position before the move.
 */
function analyzeMoveFeatures(Chess, fenBefore, moveSpec) {
  if (!Chess || !fenBefore || !moveSpec) return null;
  let beforeChess;
  let afterChess;
  try {
    beforeChess = new Chess(fenBefore);
    afterChess = new Chess(fenBefore);
  } catch {
    return null;
  }

  const prevGrid = getGrid(beforeChess);
  const mv = tryPlayMove(afterChess, moveSpec);
  if (!mv) return null;

  const afterGrid = getGrid(afterChess);
  const mover = mv.color;
  const opp = mover === "w" ? "b" : "w";

  const isKingsideCastle = mv.flags.includes("k") || mv.san === "O-O" || mv.san === "O-O+" || mv.san === "O-O#";
  const isQueensideCastle = mv.flags.includes("q") || mv.san === "O-O-O" || mv.san === "O-O-O+" || mv.san === "O-O-O#";
  const isCastle = isKingsideCastle || isQueensideCastle;
  const isCheckmate = afterChess.isCheckmate();
  const isCheck = afterChess.inCheck();
  const isCapture = Boolean(mv.captured);
  const isPromotion = Boolean(mv.promotion);

  const { attackedSqs, enemies } = getEnemyTargetsFromSquare(afterGrid, mv.to, mover);
  const valuableTargets = enemies.filter((e) => e.val >= 3); // k, q, r, b, n
  const isFork = valuableTargets.length >= 2 || (isCheck && enemies.some((e) => e.type !== "k" && e.val >= 3));

  const weakSq = mover === "w" ? "f7" : "f2";
  const weakPiece = getPieceAt(afterGrid, weakSq);
  const targetsWeakF = !isCastle && mv.piece !== "k" && attackedSqs.includes(weakSq) && weakPiece && weakPiece.color === opp && weakPiece.type === "p";

  const homeRank = mover === "w" ? "1" : "8";
  const isMinorDev = (mv.piece === "n" || mv.piece === "b") && mv.from[1] === homeRank && mv.to[1] !== homeRank;
  const controlsCenter = CENTER_SQS.has(mv.to) || attackedSqs.some((s) => CENTER_SQS.has(s));
  const rookFile = checkOpenRookFile(prevGrid, afterGrid, mv);

  // Check if this move rescued a piece that was hanging before
  const prevHanging = findHangingPieces(prevGrid, mover);
  const afterHanging = findHangingPieces(afterGrid, mover);
  const savedMovedPiece = prevHanging.some((h) => h.square === mv.from) && !afterHanging.some((h) => h.square === mv.to);

  // Check if this move defended a previously hanging friendly piece
  const afterHangingSet = new Set(afterHanging.map((h) => h.square));
  const defendedPiece = prevHanging.find(
    (h) => h.square !== mv.from && !afterHangingSet.has(h.square) && attackedSqs.includes(h.square)
  ) || null;

  // Check if capture was clearly winning material (captured piece higher value or undefended)
  const capturedVal = mv.captured ? PIECE_VAL[mv.captured] : 0;
  const moverVal = PIECE_VAL[mv.piece] || 1;
  const destOppAtk = getAttackers(afterGrid, mv.to, opp);
  const destMyDef = getAttackers(afterGrid, mv.to, mover);
  const winsMaterial = isCapture && (destOppAtk.length === 0 || capturedVal > moverVal || (destMyDef.length >= destOppAtk.length && capturedVal >= moverVal));

  // Newly hanging friendly pieces after this move
  const prevHangingSet = new Set(prevHanging.map((h) => h.square));
  const newlyHanging = afterHanging.filter((h) => !prevHangingSet.has(h.square) || h.square === mv.to);

  return {
    mv,
    mover,
    opp,
    prevGrid,
    afterGrid,
    afterChess,
    isCastle,
    isKingsideCastle,
    isQueensideCastle,
    isCheckmate,
    isCheck,
    isCapture,
    isPromotion,
    winsMaterial,
    enemies,
    valuableTargets,
    isFork,
    weakSq,
    targetsWeakF,
    isMinorDev,
    controlsCenter,
    rookFile,
    savedMovedPiece,
    defendedPiece,
    prevHanging,
    afterHanging,
    newlyHanging,
  };
}

/**
 * Describe the played move concretely: piece name, square, and what it creates/attacks.
 */
function describePlayedMove(info) {
  const { mv } = info;
  const pRu = PIECE_RU[mv.piece] || PIECE_RU.p;

  // Checkmate
  if (info.isCheckmate) {
    if (info.isCastle) {
      return `${info.isKingsideCastle ? "Короткая" : "Длинная"} рокировка (${mv.san}) ставит мат!`;
    }
    return `${pRu.nom} ${pRu.verbGo} на ${mv.to} и ставит мат!`;
  }

  // Castling
  if (info.isCastle) {
    const side = info.isKingsideCastle ? "Короткая" : "Длинная";
    const extra = info.isCheck ? " и сразу даёт шах королю" : " и подключает ладью к игре";
    return `${side} рокировка (${mv.san}) прячет короля в безопасность${extra}.`;
  }

  // Promotion
  if (info.isPromotion) {
    const promoRu = PIECE_RU[mv.promotion] || PIECE_RU.q;
    const capPart = info.isCapture ? ` со взятием на ${mv.to}` : ` на ${mv.to}`;
    const chkPart = info.isCheck ? " и даёт шах" : "";
    return `Пешка превращается в ${promoRu.acc}${capPart}${chkPart}.`;
  }

  // Base clause: who moved where (or what it captured)
  let base;
  if (info.isCapture) {
    const capRu = PIECE_RU[mv.captured] || PIECE_RU.p;
    base = `${pRu.nom} забирает ${capRu.acc} на ${mv.to}`;
  } else {
    base = `${pRu.nom} ${pRu.verbGo} на ${mv.to}`;
  }

  // Tactical / positional effects (pick top 1–2 crisp details)
  const effects = [];

  if (info.isCheck) {
    if (info.isFork) {
      const other = info.enemies.find((e) => e.type !== "k" && e.val >= 3);
      if (other) {
        effects.push(`даёт шах и одновременно нападает на ${PIECE_RU[other.type].acc} на ${other.square} (двойной удар)`);
      } else {
        effects.push("даёт шах королю");
      }
    } else {
      effects.push("даёт шах королю");
    }
  } else if (info.isFork) {
    const [t1, t2] = info.valuableTargets;
    effects.push(`нападает сразу на ${PIECE_RU[t1.type].acc} (${t1.square}) и ${PIECE_RU[t2.type].acc} (${t2.square}) — двойной удар`);
  }

  if (info.targetsWeakF && effects.length < 2) {
    effects.push(`нацеливается на слабое поле ${info.weakSq}`);
  } else if (!info.isFork && info.enemies.length && effects.length < 2) {
    const topTarget = info.enemies.find((e) => e.type !== "k") || null;
    if (topTarget && (topTarget.val >= 3 || (mv.piece !== "p" && topTarget.type === "p" && CENTER_SQS.has(topTarget.square)))) {
      effects.push(`нападает на ${PIECE_RU[topTarget.type].acc} ${topTarget.square}`);
    }
  }

  if (info.savedMovedPiece && effects.length < 2) {
    effects.push("уходя из-под боя");
  } else if (info.defendedPiece && effects.length < 2) {
    effects.push(`защищая ${PIECE_RU[info.defendedPiece.type].acc} на ${info.defendedPiece.square}`);
  }

  if (info.rookFile && effects.length < 2) {
    if (info.rookFile.kind === "opened-file") {
      effects.push(`открывая вертикаль ${info.rookFile.file} для ладьи`);
    } else {
      effects.push(`занимая открытую вертикаль ${info.rookFile.file}`);
    }
  }

  if (info.isMinorDev && effects.length < 2) {
    effects.push("выводя лёгкую фигуру в игру");
  } else if (info.controlsCenter && effects.length < 1) {
    effects.push("беря под контроль центр");
  }

  if (!effects.length) {
    if (mv.piece === "p" && EXTENDED_CENTER_SQS.has(mv.to)) {
      effects.push("захватывая пространство в центре");
    } else if (mv.piece === "k") {
      effects.push("уводя короля на более безопасное поле");
    }
  }

  if (!effects.length) {
    return `${base}.`;
  }
  if (effects.length === 1) {
    return `${base}, ${effects[0]}.`;
  }
  return `${base}, ${effects[0]} и ${effects[1]}.`;
}

/**
 * Explain concretely WHY a move is bad (hanging piece, cheaper attacker, mate allowed, or punishmentPvSan[0]).
 */
function describeErrorReason(Chess, info, moveData) {
  const { mover, opp, mv, afterChess } = info;

  // 1. Check if move allows a forced mate
  if (moveData.evalMate !== null && moveData.evalMate !== undefined) {
    const oppHasMate = (mover === "w" && moveData.evalMate < 0) || (mover === "b" && moveData.evalMate > 0);
    if (oppHasMate && Math.abs(moveData.evalMate) > 0) {
      const mNum = Math.abs(moveData.evalMate);
      const punishSpec = moveData.punishmentPvSan?.[0] || moveData.punishmentPv?.[0];
      const punishPart = punishSpec ? ` после ${punishSpec}` : "";
      return `Этот ход пропускает форсированный мат в ${mNum}${punishPart}.`;
    }
  }

  // 2. Simulate first punishment move on afterChess
  const punishSpec = moveData.punishmentPvSan?.[0] || moveData.punishmentPv?.[0] || null;
  let punishInfo = null;
  if (punishSpec) {
    punishInfo = analyzeMoveFeatures(Chess, afterChess.fen(), punishSpec);
  }
  const punishSan = punishInfo?.mv?.san || moveData.punishmentPvSan?.[0] || null;

  // 3. Pick the most relevant hanging piece (prioritize moved piece, then newly hanging, then highest value)
  const movedHanging = info.afterHanging.find((h) => h.square === mv.to) || null;
  const primaryHanging = movedHanging || info.newlyHanging[0] || info.afterHanging[0] || null;

  // Case A: Punishment directly captures a friendly piece
  if (punishInfo && punishInfo.isCapture) {
    const capRu = PIECE_RU[punishInfo.mv.captured] || PIECE_RU.p;
    const targetSq = punishInfo.mv.to;

    if (targetSq === mv.to) {
      return `Ход ${mv.san} подставляет ${capRu.acc} на ${targetSq} под бой — соперник сразу забирает ${capRu.pron} ходом ${punishSan}.`;
    }
    const matchingHang = info.afterHanging.find((h) => h.square === targetSq);
    if (matchingHang && matchingHang.reason === "undefended") {
      return `Этот ход оставляет ${capRu.acc} на ${targetSq} без защиты — соперник может забрать ${capRu.pron} ходом ${punishSan}.`;
    }
    return `После ${mv.san} соперник выигрывает ${capRu.acc} на ${targetSq} ходом ${punishSan}.`;
  }

  // Case B: Punishment gives checkmate or a fork or strong check
  if (punishInfo) {
    if (punishInfo.isCheckmate) {
      return `Этот ход сразу допускает мат ходом ${punishSan}!`;
    }
    if (punishInfo.isFork && punishInfo.valuableTargets.length >= 2) {
      const [t1, t2] = punishInfo.valuableTargets;
      return `Ты зевнул двойной удар ${punishSan} с нападением на ${PIECE_RU[t1.type].acc} (${t1.square}) и ${PIECE_RU[t2.type].acc} (${t2.square}).`;
    }
    if (punishInfo.isCheck) {
      return `Ход ${mv.san} ослабляет короля — соперник перехватывает инициативу шахом ${punishSan}.`;
    }
  }

  // Case C: A friendly piece is hanging even if engine's first reply is a quiet threat
  if (primaryHanging) {
    const hRu = PIECE_RU[primaryHanging.type] || PIECE_RU.p;
    if (primaryHanging.reason === "undefended") {
      const verb = primaryHanging.square === mv.to ? "подставляет" : "оставляет";
      return `Этот ход ${verb} ${hRu.acc} на ${primaryHanging.square} под боем без защиты.`;
    }
    if (primaryHanging.reason === "cheaper") {
      const atkRu = PIECE_RU[primaryHanging.attacker.type] || PIECE_RU.p;
      return `${hRu.nom} на ${primaryHanging.square} попадает под удар более дешёвой фигуры — ${atkRu.gen}.`;
    }
  }

  // Case D: Punishment creates a direct attack on a valuable piece
  if (punishInfo && punishInfo.valuableTargets.length) {
    const t = punishInfo.valuableTargets[0];
    if (t.type !== "k") {
      return `Соперник перехватывает инициативу ходом ${punishSan}, нападая на ${PIECE_RU[t.type].acc} на ${t.square}.`;
    }
  }

  if (punishSan) {
    return `После ${mv.san} соперник получает сильный ответ ${punishSan}.`;
  }

  return null;
}

/**
 * Describe the concrete chess idea behind Stockfish's bestSan on the position before the move.
 */
function describeBestMoveIdea(Chess, prevFen, moveData, playedInfo) {
  const bestSpec = moveData.bestSan || moveData.bestPvSan?.[0] || moveData.bestUci || null;
  if (!bestSpec) return null;

  const bestInfo = analyzeMoveFeatures(Chess, prevFen, bestSpec);
  const san = bestInfo?.mv?.san || moveData.bestSan || bestSpec;
  if (!bestInfo) {
    return `Сильнее выглядело ${san}.`;
  }

  const { mv } = bestInfo;
  const pRu = PIECE_RU[mv.piece] || PIECE_RU.p;
  const isMiss = moveData.classification === "miss";
  const leadStrong = isMiss ? "Выигрывало" : "Сильнее было сыграть";

  if (bestInfo.isCheckmate) {
    return `К немедленному мату вело ${san}!`;
  }

  if (bestInfo.isCastle) {
    const side = bestInfo.isKingsideCastle ? "короткую" : "длинную";
    return `Лучше было увести короля в ${side} рокировку (${san}).`;
  }

  if (bestInfo.isPromotion) {
    const promoRu = PIECE_RU[mv.promotion] || PIECE_RU.q;
    return `${leadStrong} ${san}, превращая пешку в ${promoRu.acc}.`;
  }

  if (bestInfo.isCapture && bestInfo.isCheck) {
    const capRu = PIECE_RU[mv.captured] || PIECE_RU.p;
    return `Выигрывало взятие ${san} с шахом и выигрышем ${capRu.gen}.`;
  }

  if (bestInfo.isFork && bestInfo.valuableTargets.length >= 2) {
    const [t1, t2] = bestInfo.valuableTargets;
    return `${leadStrong} ${san} — двойной удар на ${PIECE_RU[t1.type].acc} (${t1.square}) и ${PIECE_RU[t2.type].acc} (${t2.square}).`;
  }

  if (bestInfo.isCapture) {
    const capRu = PIECE_RU[mv.captured] || PIECE_RU.p;
    if (bestInfo.winsMaterial) {
      return `${isMiss ? "Выигрывало взятие" : "Сильнее было забрать"} ${capRu.acc} на ${mv.to} ходом ${san}.`;
    }
    return `Точнее было разменяться на ${mv.to} ходом ${san}.`;
  }

  if (bestInfo.savedMovedPiece) {
    return `Лучше было увести ${pRu.acc} из-под боя на ${mv.to} (${san}).`;
  }

  if (bestInfo.defendedPiece) {
    const defRu = PIECE_RU[bestInfo.defendedPiece.type] || PIECE_RU.p;
    return `Лучше было защитить ${defRu.acc} на ${bestInfo.defendedPiece.square} ходом ${san}.`;
  }

  if (bestInfo.isCheck) {
    return `${leadStrong} ${san} с шахом, перехватывая инициативу.`;
  }

  if (bestInfo.isMinorDev) {
    const target = bestInfo.enemies.find((e) => e.type !== "k");
    if (target && (target.val >= 3 || CENTER_SQS.has(target.square))) {
      return `${leadStrong} ${san} — развивая ${pRu.acc} с нападением на ${PIECE_RU[target.type].acc} ${target.square}.`;
    }
    if (bestInfo.targetsWeakF) {
      return `${leadStrong} ${san} — развивая ${pRu.acc} и нацеливаясь на слабое поле ${bestInfo.weakSq}.`;
    }
    return `${leadStrong} ${san}, развивая ${pRu.acc} и укрепляя центр.`;
  }

  if (bestInfo.targetsWeakF) {
    return `${leadStrong} ${san}, нацеливаясь на слабое поле ${bestInfo.weakSq}.`;
  }

  if (bestInfo.valuableTargets.length) {
    const t = bestInfo.valuableTargets.find((e) => e.type !== "k");
    if (t) {
      return `${leadStrong} ${san} с нападением на ${PIECE_RU[t.type].acc} на ${t.square}.`;
    }
  }

  if (bestInfo.rookFile) {
    return `Лучше было сыграть ${san}, захватывая вертикаль ${bestInfo.rookFile.file} ладьёй.`;
  }

  if (bestInfo.controlsCenter) {
    return `Лучше было сыграть ${san}, усиливая контроль центра.`;
  }

  // Avoid echoing best move if somehow identical to played move
  if (playedInfo?.mv?.san === san) return null;
  return `Сильнее было сыграть ${san}, переводя ${pRu.acc} на более активное поле ${mv.to}.`;
}

/**
 * Instant deterministic Russian comment from Stockfish math + chess.js board analysis (100% offline).
 */
export function buildOfflineCoachComment(moveData, context = {}) {
  const { Chess = null, prevFen = null } = context || {};

  if (!moveData || !moveData.classification) {
    if (moveData && moveData.ply > 0 && moveData.san) {
      const numPrefix = moveData.moveNumber
        ? (moveData.color === "b" ? `${moveData.moveNumber}...` : `${moveData.moveNumber}. `)
        : "";
      const sanHtml = formatSanHtml(moveData.san, moveData.color);
      const playedInfo = analyzeMoveFeatures(Chess, prevFen, moveData.san);
      const moveDesc = playedInfo ? describePlayedMove(playedInfo) : "";
      return {
        headline: `Ход ${numPrefix}${moveData.san}`,
        headlineHtml: `Ход ${escapeHtml(numPrefix)}${sanHtml}`,
        text: moveDesc
          ? `${moveDesc} Запусти «Анализ» в «Отчёте», чтобы увидеть оценку Stockfish и разбор ошибок.`
          : "Анализ ещё не запущен. Открой «Отчёт» и нажми «Анализ», чтобы увидеть оценку и разбор ошибок.",
      };
    }
    return {
      headline: "Начальная позиция",
      headlineHtml: "Начальная позиция",
      text: "Листай ходы кнопкой «Далее» или открой «Отчёт» и нажми «Анализ».",
    };
  }

  const label = getClassificationLabel(moveData.classification);
  const evText = formatEval(moveData.evalCp ?? 0, moveData.evalMate);
  const bestHint = moveData.bestSan || moveData.bestUci || "";
  const sanHtml = formatSanHtml(moveData.san, moveData.color);

  const playedInfo = analyzeMoveFeatures(Chess, prevFen, moveData.san);
  const moveDesc = playedInfo ? describePlayedMove(playedInfo) : null;
  const sameAsBest = Boolean(
    bestHint && (bestHint === moveData.san || (moveData.bestUci && moveData.bestUci === moveData.uci))
  );

  switch (moveData.classification) {
    case "brilliant": {
      const headline = `${label} (${moveData.san}!!)`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml}!!)`;
      const text = moveDesc
        ? `${moveDesc} Блестящая жертва материала ради решающей атаки или тактического перевеса (${evText}).`
        : `Блестящая жертва ${moveData.san}! Материал отдан ради решающей атаки (${evText}).`;
      return { headline, headlineHtml, text };
    }

    case "great": {
      const headline = `${label} (${moveData.san}!)`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml}!)`;
      const text = moveDesc
        ? `${moveDesc} Единственный сильный ход в критический момент — остальные продолжения заметно хуже (${evText}).`
        : `Единственный сильный ход ${moveData.san} в критический момент (${evText}).`;
      return { headline, headlineHtml, text };
    }

    case "book": {
      const headline = `${label} (${moveData.san})`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml})`;
      const text = moveDesc
        ? `${moveDesc} Известное дебютное продолжение — позиция в рамках теории (${evText}).`
        : `Ход ${moveData.san} — известное дебютное продолжение (${evText}).`;
      return { headline, headlineHtml, text };
    }

    case "best":
    case "excellent": {
      const headline = `${label} (${moveData.san})`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml})`;
      if (playedInfo?.isCheckmate) {
        return { headline, headlineHtml, text: `${moveDesc} Отличное завершение партии!` };
      }
      const tail = moveData.classification === "best"
        ? `Это лучший выбор движка (${evText}).`
        : `Сильное продолжение, удерживающее позицию (${evText}).`;
      const text = moveDesc ? `${moveDesc} ${tail}` : `${moveData.san} — сильный ход (${evText}).`;
      return { headline, headlineHtml, text };
    }

    case "good": {
      const headline = `${label} (${moveData.san})`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml})`;
      const bestIdea = !sameAsBest ? describeBestMoveIdea(Chess, prevFen, moveData, playedInfo) : null;
      const parts = [moveDesc || `Надёжный ход ${moveData.san}.`];
      if (bestIdea) {
        parts.push(bestIdea);
      } else {
        parts.push(`Позиция остаётся устойчивой (${evText}).`);
      }
      return { headline, headlineHtml, text: parts.join(" ") };
    }

    case "miss": {
      const headline = `${label} (${moveData.san})`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml})`;
      const bestIdea = !sameAsBest ? describeBestMoveIdea(Chess, prevFen, moveData, playedInfo) : null;
      const parts = [
        moveDesc
          ? `${moveDesc} Однако был упущен сильный шанс (оценка ${evText}).`
          : `Упущен сильный шанс — оценка откатилась к ${evText}.`,
      ];
      if (bestIdea) parts.push(bestIdea);
      return { headline, headlineHtml, text: parts.join(" ") };
    }

    case "inaccuracy":
    case "mistake":
    case "blunder": {
      const mark = moveData.classification === "blunder" ? "??" : moveData.classification === "mistake" ? "?" : "?!";
      const headline = `${label} (${moveData.san}${mark})`;
      const headlineHtml = `${escapeHtml(label)} (${sanHtml}${mark})`;

      const reason = playedInfo ? describeErrorReason(Chess, playedInfo, moveData) : null;
      const bestIdea = !sameAsBest ? describeBestMoveIdea(Chess, prevFen, moveData, playedInfo) : null;

      const parts = [];
      if (reason) {
        parts.push(reason);
      } else if (moveDesc) {
        const dropNote = moveData.classification === "blunder"
          ? `Это серьёзная ошибка — оценка резко изменилась до ${evText}.`
          : moveData.classification === "mistake"
            ? `Позиция заметно ухудшилась (${evText}).`
            : `Позиция немного просела (${evText}).`;
        parts.push(`${moveDesc} ${dropNote}`);
      } else {
        parts.push(`Оценка изменилась до ${evText}.`);
      }

      if (bestIdea) {
        parts.push(bestIdea);
      }

      return { headline, headlineHtml, text: parts.join(" ") };
    }

    default:
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: moveDesc ? `${moveDesc} (Оценка ${evText}).` : `Ход ${moveData.san} (оценка ${evText}).`,
      };
  }
}

/* ==========================================================================
   Online Gemini API Coach (untouched reliable v21 pipeline)
   ========================================================================== */

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

function shortenText(msg, maxLen = 180) {
  const clean = String(msg || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? clean.slice(0, maxLen - 1).trimEnd() + "…" : clean;
}

/**
 * Parse exact HTTP error from Google/proxy response and log full details to console.error.
 */
async function readHttpError(res, model) {
  let rawBody = "";
  let errorMessage = "";
  try {
    rawBody = await res.text();
    if (rawBody) {
      try {
        const data = JSON.parse(rawBody);
        errorMessage = data?.error?.message || data?.message || "";
      } catch {
        errorMessage = rawBody.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      }
    }
  } catch (readErr) {
    console.error("[ChessLab Coach] Failed to read error response body:", readErr);
  }

  if (!errorMessage) {
    errorMessage = res.statusText || "Неизвестная ошибка сервера";
  }

  const formatted = shortenText(`HTTP ${res.status} (${model}): ${errorMessage}`, 180);
  console.error("[ChessLab Coach] API Error:", {
    status: res.status,
    model,
    message: errorMessage,
    rawBody: rawBody.slice(0, 600),
  });
  return formatted;
}

/**
 * Fetch wrapper with 30s timeout and external AbortSignal support.
 * Only produces "Проверьте VPN или URL" on real network failure (TypeError) or timeout (AbortError).
 */
async function fetchWithTimeout(url, options = {}, externalSignal = null, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      console.error("[ChessLab Coach] Request timeout:", { timeoutMs, err });
      const timeoutErr = new Error("Таймаут ответа ИИ (30с) — проверьте VPN или URL");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    if (err?.name === "AbortError") {
      throw err;
    }
    console.error("[ChessLab Coach] Network fetch error:", err);
    const netErr = new Error("Сетевой сбой — проверьте VPN или URL");
    netErr.isNetwork = true;
    throw netErr;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Query GET {baseUrl}/v1beta/models?key={apiKey} once per (baseUrl, key)
 * and select available models supporting generateContent.
 */
async function resolveModelsForKey(baseUrl, apiKey, signal) {
  const cacheKey = `${baseUrl}|${apiKey}`;
  if (modelListCache.has(cacheKey)) {
    return modelListCache.get(cacheKey);
  }

  let res;
  try {
    res = await fetchWithTimeout(
      `${baseUrl}/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { method: "GET" },
      signal,
      DISCOVERY_TIMEOUT_MS
    );
  } catch (err) {
    if (err?.name === "AbortError" && !err?.isTimeout) throw err;
    if (err?.isNetwork || err?.isTimeout) throw err;
    console.error("[ChessLab Coach] Model discovery failed:", err);
    return FALLBACK_MODELS;
  }

  if (res.status === 401 || res.status === 403) {
    const msg = await readHttpError(res, "models");
    const authErr = new Error(msg);
    authErr.isAuthOrRegion = true;
    throw authErr;
  }

  if (!res.ok) {
    await readHttpError(res, "models");
    return FALLBACK_MODELS;
  }

  let data;
  try {
    data = await res.json();
  } catch (parseErr) {
    console.error("[ChessLab Coach] Invalid JSON from /v1beta/models:", parseErr);
    return FALLBACK_MODELS;
  }

  const available = (data?.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, "").trim())
    .filter(Boolean);

  if (!available.length) {
    return FALLBACK_MODELS;
  }

  const availableSet = new Set(available);
  const matched = PREFERRED_MODELS.filter((m) => availableSet.has(m));

  if (matched.length) {
    const top = matched.slice(0, 3);
    modelListCache.set(cacheKey, top);
    return top;
  }

  const autoFlash = available.filter(
    (m) => /^gemini-/i.test(m) && /flash/i.test(m) && !/image|tts|audio|live|thinking|exp|001$/i.test(m)
  );
  if (autoFlash.length) {
    autoFlash.sort().reverse();
    const top = autoFlash.slice(0, 3);
    modelListCache.set(cacheKey, top);
    return top;
  }

  return FALLBACK_MODELS;
}

/**
 * Request a live 2-3 sentence Russian explanation from Gemini using strictly Stockfish facts (in SAN).
 */
export async function askGeminiCoach(moveData, settings, { signal = null } = {}) {
  const keys = String(settings.geminiKeys || "")
    .split(/[\r\n,]+/)
    .map((k) => k.trim())
    .filter(Boolean);

  if (!keys.length) {
    throw new Error("Добавь API-ключ Gemini во вкладке «Настройки».");
  }

  const rawBaseUrl = String(settings.geminiBaseUrl || "").trim().replace(/\/+$/, "");
  const baseUrl = rawBaseUrl || DEFAULT_BASE_URL;

  const sideRu = moveData.color === "w" ? "Белые" : "Чёрные";
  const evalBefore = formatEval(moveData.evalBeforeCp ?? 0, moveData.evalBeforeMate);
  const evalAfter = formatEval(moveData.evalCp ?? 0, moveData.evalMate);
  const pvBestList = moveData.bestPvSan?.length ? moveData.bestPvSan : (moveData.bestPv || []);
  const pvPunishList = moveData.punishmentPvSan?.length ? moveData.punishmentPvSan : (moveData.punishmentPv || []);
  const pvBest = pvBestList.slice(0, 5).join(" ");
  const pvPunish = pvPunishList.slice(0, 5).join(" ");

  const prompt = [
    "Ты шахматный тренер. Объясни ОДИН ход игрока живо и понятно на русском языке (строго 2–3 коротких предложения, простым текстом без Markdown, звёздочек и обратных кавычек, без воды и без выдуманных ходов).",
    "Опирайся ТОЛЬКО на факты от Stockfish ниже (ходы приведены в стандартной нотации SAN):",
    `- Позиция после хода (FEN): ${moveData.fen}`,
    `- Кто ходил: ${sideRu}`,
    `- Сделанный ход: ${moveData.san} (${getClassificationLabel(moveData.classification)})`,
    `- Оценка до хода: ${evalBefore} -> после хода: ${evalAfter}`,
    `- Лучший ход Stockfish: ${moveData.bestSan || moveData.bestUci || "не указан"}`,
    pvBest ? `- Идея лучшего хода (SAN): ${pvBest}` : "",
    pvPunish ? `- Вариант наказания за сделанный ход (SAN): ${pvPunish}` : "",
    "Скажи: 1) в чём конкретный минус/плюс сделанного хода; 2) в чём идея лучшего хода.",
  ].filter(Boolean).join("\n");

  let lastError = null;

  for (const rawKey of keys) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const apiKey = rawKey.trim();
    if (!apiKey) continue;

    let models;
    try {
      models = await resolveModelsForKey(baseUrl, apiKey, signal);
    } catch (err) {
      if (err?.name === "AbortError" && !err?.isTimeout) throw err;
      if (err?.isTimeout || err?.isNetwork) throw err;
      lastError = err;
      continue;
    }

    for (const model of models) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 350,
        },
      };

      try {
        const res = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
          signal,
          REQUEST_TIMEOUT_MS
        );

        if (res.status === 503) {
          lastError = new Error(await readHttpError(res, model));
          continue;
        }

        if (res.status === 429) {
          lastError = new Error(await readHttpError(res, model));
          await sleep(700, signal);
          continue;
        }

        if (!res.ok) {
          lastError = new Error(await readHttpError(res, model));
          if (res.status === 401 || res.status === 403) {
            break;
          }
          continue;
        }

        let data;
        try {
          data = await res.json();
        } catch (parseErr) {
          console.error("[ChessLab Coach] Invalid JSON response:", parseErr);
          lastError = new Error(`HTTP ${res.status} (${model}): Некорректный JSON от сервера`);
          continue;
        }

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const rawText = parts
          .filter((p) => !p.thought && p.text)
          .map((p) => p.text)
          .join("\n")
          .trim();
        const text = stripMarkdown(rawText);

        if (text) {
          return { text, model };
        }

        const blockReason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || "EMPTY";
        console.error("[ChessLab Coach] Empty response payload:", { model, blockReason, data });
        lastError = new Error(shortenText(`HTTP ${res.status} (${model}): Пустой ответ (${blockReason})`, 180));
      } catch (err) {
        if (err?.name === "AbortError" && !err?.isTimeout) {
          throw err;
        }
        if (err?.isTimeout || err?.isNetwork) {
          throw err;
        }
        console.error("[ChessLab Coach] Unexpected error:", err);
        lastError = new Error(shortenText(err?.message || "Неизвестная ошибка при запросе к Gemini", 180));
      }
    }
  }

  throw lastError || new Error("Не удалось получить ответ от Gemini API.");
}
