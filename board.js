/**
 * board.js — Custom responsive chessboard (CSS Grid + persistent GPU piece layer + SVG arrows + badges)
 * - Probes ./pieces/ ONCE at startup and caches resolved URLs (zero 404 flicker on moves)
 * - Keeps persistent DOM nodes for unchanged pieces and smoothly animates moves via transform (0.16s ease-out)
 * - Pieces are NEVER drawn via Unicode or hand-coded SVG
 */

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];


const END_BADGE_META = {
  win: {
    cls: "end-badge-win",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.2 17.5h15.6l1.2-8.4-4.7 3.4L12 5.4l-4.3 7.1L3 9.1l1.2 8.4z" fill="currentColor"/><rect x="4.6" y="18.6" width="14.8" height="2" rx="1" fill="currentColor"/></svg>',
  },
  loss: {
    cls: "end-badge-loss",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.6 4.5L7.6 19.5M16.4 4.5L14.4 19.5M4.5 9.4h15M3.8 14.6h15" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/></svg>',
  },
};

const BADGE_META = {
  brilliant:  { cls: "badge-brilliant",  svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.4" y="3.2" width="4.2" height="11.2" rx="2.1" fill="currentColor"/><circle cx="7.5" cy="18.6" r="2.2" fill="currentColor"/><rect x="14.4" y="3.2" width="4.2" height="11.2" rx="2.1" fill="currentColor"/><circle cx="16.5" cy="18.6" r="2.2" fill="currentColor"/></svg>' },
  great:      { cls: "badge-great",      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9.6" y="3.2" width="4.8" height="11.2" rx="2.4" fill="currentColor"/><circle cx="12" cy="18.6" r="2.2" fill="currentColor"/></svg>' },
  best:       { cls: "badge-best",       svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="12.00,3.32 14.44,9.56 21.13,9.95 15.95,14.20 17.64,20.68 12.00,17.07 6.36,20.68 8.05,14.20 2.87,9.95 9.56,9.56" fill="currentColor"/></svg>' },
  excellent:  { cls: "badge-excellent",  svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="10.8" width="4" height="9.4" rx="1.4" fill="currentColor"/><path d="M9 10.8l2.6-5.9c.4-.9 1.4-1.3 2.3-.9.9.4 1.3 1.3 1 2.2l-.9 3.4h4.4c1.3 0 2.3 1.2 2 2.5l-1.1 6.1c-.2 1.2-1.2 2-2.3 2H9v-9.4z" fill="currentColor"/></svg>' },
  good:       { cls: "badge-good",       svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.8 12.8l4.8 4.8L19.2 6.4" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
  book:       { cls: "badge-book",       svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.1 6.5C9.1 5.5 6.6 5.2 3.9 5.7c-.5.1-.9.6-.9 1.1v10.2c0 .7.6 1.2 1.3 1.1 2.5-.4 4.8-.1 6.8.9V6.5zM12.9 6.5c2-1 4.5-1.3 7.2-.8.5.1.9.6.9 1.1v10.2c0 .7-.6 1.2-1.3 1.1-2.5-.4-4.8-.1-6.8.9V6.5z" fill="currentColor"/></svg>' },
  inaccuracy: { cls: "badge-inaccuracy", svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.8 8.2c0-2.6 2-4.6 4.7-4.6 2.6 0 4.5 1.6 4.5 4 0 1.7-.9 2.8-2.2 3.6-.8.5-1.1.9-1.1 1.8v.9H6.8v-1.1c0-1.6.6-2.5 1.8-3.3.9-.6 1.4-1 1.4-1.8 0-.9-.6-1.5-1.6-1.5-1 0-1.7.7-1.8 2H3.8z" fill="currentColor"/><circle cx="8.3" cy="18.6" r="1.9" fill="currentColor"/><rect x="16.4" y="3.5" width="3.8" height="10.8" rx="1.9" fill="currentColor"/><circle cx="18.3" cy="18.6" r="1.9" fill="currentColor"/></svg>' },
  mistake:    { cls: "badge-mistake",    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.8 8.4c0-2.9 2.3-5.1 5.3-5.1 2.9 0 5.1 1.8 5.1 4.5 0 1.9-1 3.1-2.5 4-.9.5-1.3 1-1.3 2v.9h-3.4v-1.1c0-1.8.7-2.8 2.1-3.7 1-.6 1.6-1.1 1.6-2 0-1-.7-1.6-1.8-1.6-1.2 0-1.9.8-2 2.1H6.8z" fill="currentColor"/><circle cx="11.7" cy="18.5" r="2.2" fill="currentColor"/></svg>' },
  miss:       { cls: "badge-miss",       svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.2 6.2l11.6 11.6M17.8 6.2L6.2 17.8" fill="none" stroke="currentColor" stroke-width="3.7" stroke-linecap="round"/></svg>' },
  blunder:    { cls: "badge-blunder",    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.2 8.2c0-2.4 1.9-4.4 4.5-4.4 2.5 0 4.3 1.5 4.3 3.9 0 1.7-.9 2.7-2.1 3.5-.7.5-1 .9-1 1.7v.9H5.2v-1c0-1.5.6-2.4 1.7-3.2.8-.6 1.3-1 1.3-1.7 0-.8-.6-1.4-1.5-1.4-.9 0-1.6.6-1.7 1.7H2.2z" fill="currentColor"/><circle cx="6.6" cy="18.4" r="1.8" fill="currentColor"/><path d="M13 8.2c0-2.4 1.9-4.4 4.5-4.4 2.5 0 4.3 1.5 4.3 3.9 0 1.7-.9 2.7-2.1 3.5-.7.5-1 .9-1 1.7v.9H16v-1c0-1.5.6-2.4 1.7-3.2.8-.6 1.3-1 1.3-1.7 0-.8-.6-1.4-1.5-1.4-.9 0-1.6.6-1.7 1.7H13z" fill="currentColor"/><circle cx="17.4" cy="18.4" r="1.8" fill="currentColor"/></svg>' },
};

// Module-level local-pieces probe & URL cache (shared across all board instances)
let localPiecesAvailable = null; // null = unknown, true = local ./pieces/ ok, false = fallback CDN
let localProbePromise = null;
const pieceUrlCache = new Map(); // `${pieceSet}:${pieceCode}` -> working URL

function probeLocalPieces() {
  if (localPiecesAvailable !== null) {
    return Promise.resolve(localPiecesAvailable);
  }
  if (!localProbePromise) {
    localProbePromise = fetch("./pieces/wK.svg", { method: "HEAD" })
      .then((res) => {
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        localPiecesAvailable = res.ok && !ct.includes("text/html");
        return localPiecesAvailable;
      })
      .catch(() => {
        localPiecesAvailable = false;
        return false;
      });
  }
  return localProbePromise;
}

function getCdnPieceUrl(setName, pieceCode) {
  return `https://raw.githubusercontent.com/lichess-org/lila/master/public/piece/${setName}/${pieceCode}.svg`;
}


const FIGURINE_SVGS = {
  K: '<svg class="fig-icon fig-__COLOR__" viewBox="0 0 24 24" aria-hidden="true"><path class="fig-stroke-only" d="M12 2.4v4.4M9.8 4.4h4.4" stroke-linecap="round"/><path d="M6.4 20.6h11.2v-2.1l1.9-6.6c.4-1.5-.6-2.9-2.1-2.9-1.5 0-2.6.9-3.1 2.2-.5-1.4-1.2-2.4-2.3-2.4s-1.8 1-2.3 2.4C9.2 9.9 8.1 9 6.6 9c-1.5 0-2.5 1.4-2.1 2.9l1.9 6.6v2.1z" stroke-linejoin="round"/></svg>',
  Q: '<svg class="fig-icon fig-__COLOR__" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.6 20.6h12.8v-2.2l2.1-9.6-4.1 3.7-2.2-6.8-2.2 5.4-2.2-5.4-2.2 6.8-4.1-3.7 2.1 9.6v2.2z" stroke-linejoin="round"/><circle cx="3.5" cy="7.5" r="1.3"/><circle cx="9.8" cy="4.8" r="1.3"/><circle cx="14.2" cy="4.8" r="1.3"/><circle cx="20.5" cy="7.5" r="1.3"/></svg>',
  R: '<svg class="fig-icon fig-__COLOR__" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 20.6h13v-2.4l-1.5-1.3V9.6l1.5-1.5V4.4h-2.8v2.1h-2.3V4.4h-2.8v2.1H8.3V4.4H5.5v3.7L7 9.6v7.3l-1.5 1.3v2.4z" stroke-linejoin="round"/></svg>',
  B: '<svg class="fig-icon fig-__COLOR__" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="4.2" r="1.5"/><path d="M6 20.6h12v-2.1c-1.5-.6-2.5-1.3-3-2.3 1.5-1.5 2.2-3.3 2.2-5.2 0-2.6-2.1-4.8-5.2-5.7-3.1.9-5.2 3.1-5.2 5.7 0 1.9.7 3.7 2.2 5.2-.5 1-1.5 1.7-3 2.3v2.1z" stroke-linejoin="round"/></svg>',
  N: '<svg class="fig-icon fig-__COLOR__" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 20.6h12v-2.3c-.2-3-1-5.4-1.8-7.6-.9-2.8-2.9-5-5.7-5.8L9.6 3.3 7.7 4.7 6.3 4.2l.2 2.2c-1.5 1.5-2.6 3.5-2.9 5.3l1.7 1.1c1.2-.6 2.5-1.1 3.7-1.3-.4 1.6-1.5 3.3-3 4.8v4.3z" stroke-linejoin="round"/></svg>',
};

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Figurine Notation helper: replaces piece letters (K, Q, R, B, N) in SAN
 * with compact monochrome inline-SVG icons (Chess.com style).
 */
export function formatSanHtml(san, color = "w") {
  if (!san) return "";
  const side = color === "b" ? "b" : "w";
  const renderIcon = (letter) => FIGURINE_SVGS[letter].replace("__COLOR__", side);

  let prefix = "";
  let rest = String(san);

  if (/^[KQRBN]/.test(rest)) {
    prefix = renderIcon(rest[0]);
    rest = rest.slice(1);
  }

  const promoMatch = rest.match(/^(.*)=([QRBN])(.*)$/);
  if (promoMatch) {
    const [, before, promoPiece, after] = promoMatch;
    return `<span class="san-fig">${prefix}${escapeHtml(before)}=${renderIcon(promoPiece)}${escapeHtml(after)}</span>`;
  }

  return `<span class="san-fig">${prefix}${escapeHtml(rest)}</span>`;
}

export function getBadgeMeta(type) {
  return BADGE_META[type] || BADGE_META.good;
}

export class ChessBoardUI {
  constructor(container, options = {}) {
    this.container = container;
    this.orientation = options.orientation || "w";
    this.pieceSet = options.pieceSet || "local"; // 'local' -> ./pieces/wK.svg with 'fresca' fallback
    this.interactive = options.interactive ?? true;
    this.getLegalMoves = options.getLegalMoves || (() => []);
    this.onMoveAttempt = options.onMoveAttempt || (() => false);

    this.fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    this.lastMove = null; // { from, to }
    this.badge = null;    // { square, type }
    this.endBadges = [];  // [{ square, type: 'win' | 'loss' }]
    this.arrows = [];     // [{ from, to, color }]
    this.checkSquare = null;
    this.matedSquare = null;

    this.selectedSquare = null;
    this.legalTargets = [];
    this.dragging = null;

    this.gridCells = [];
    this.squareEls = new Map();
    this.pieceNodes = new Map(); // square -> { el, img, piece, animTimer }
    this.hasRenderedPieces = false;
    this._orientationDirty = true;
    this._skipNextAnim = false;
    this._waitingProbe = false;

    this._initDom();

    // Kick off single startup probe immediately so local vs fallback is known before moves happen
    if (this.pieceSet === "local" && localPiecesAvailable === null) {
      probeLocalPieces();
    }
  }

  _initDom() {
    this.container.innerHTML = "";
    this.gridCells = [];
    this.squareEls.clear();

    // 1. Persistent 64 board squares (never wiped with innerHTML = "")
    for (let r = 0; r < 8; r++) {
      const row = [];
      for (let f = 0; f < 8; f++) {
        const sq = document.createElement("div");
        sq.className = "sq";
        sq.dataset.gridR = String(r);
        sq.dataset.gridF = String(f);
        sq.addEventListener("pointerdown", (e) => this._onPointerDown(e, sq));

        let rankEl = null;
        if (f === 0) {
          rankEl = document.createElement("span");
          rankEl.className = "coord-rank";
          sq.appendChild(rankEl);
        }

        let fileEl = null;
        if (r === 7) {
          fileEl = document.createElement("span");
          fileEl.className = "coord-file";
          sq.appendChild(fileEl);
        }

        const hintEl = document.createElement("span");
        hintEl.className = "sq-hint";
        hintEl.hidden = true;
        sq.appendChild(hintEl);

        this.container.appendChild(sq);
        row.push({ el: sq, rankEl, fileEl, hintEl });
      }
      this.gridCells.push(row);
    }

    // 2. Persistent GPU-accelerated piece layer
    this.piecesLayer = document.createElement("div");
    this.piecesLayer.className = "pieces-layer";
    this.container.appendChild(this.piecesLayer);

    // 3. SVG arrow overlay
    this.arrowSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.arrowSvg.setAttribute("class", "board-arrows");
    this.arrowSvg.setAttribute("viewBox", "0 0 800 800");
    this.container.appendChild(this.arrowSvg);

    // 4. Persistent corner badge overlay
    this.badgesLayer = document.createElement("div");
    this.badgesLayer.className = "badges-layer";
    this.badgeSlot = document.createElement("div");
    this.badgeSlot.className = "badge-slot";
    this.badgeSlot.hidden = true;
    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "sq-badge";
    this.badgeSlot.appendChild(this.badgeEl);
    this.badgesLayer.appendChild(this.badgeSlot);
    this.endBadgesContainer = document.createElement("div");
    this.endBadgesContainer.className = "end-badges-container";
    this.badgesLayer.appendChild(this.endBadgesContainer);
    this.container.appendChild(this.badgesLayer);

    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
    window.addEventListener("pointercancel", () => this._cancelDrag());
    window.addEventListener("blur", () => this._cancelDrag());
  }

  setPieceSet(pieceSet) {
    const nextSet = pieceSet || "local";
    if (this.pieceSet === nextSet) return;
    this.pieceSet = nextSet;

    if (this.pieceSet === "local" && localPiecesAvailable === null) {
      probeLocalPieces().then(() => this._refreshAllPieceSources());
      return;
    }
    this._refreshAllPieceSources();
  }

  setOrientation(color) {
    const next = color === "b" ? "b" : "w";
    if (this.orientation === next) return;
    this.orientation = next;
    this._orientationDirty = true;
    this.render({ animate: false });
  }

  flip() {
    this.setOrientation(this.orientation === "w" ? "b" : "w");
  }

  setPosition({ fen, lastMove = null, badge = null, endBadges = [], arrows = [], checkSquare = null, matedSquare = null, animate = true, animDurationMs = null }) {
    this._cancelDrag();
    if (fen) this.fen = fen;
    this.lastMove = lastMove;
    this.badge = badge;
    this.endBadges = Array.isArray(endBadges) ? endBadges : [];
    this.arrows = arrows;
    this.checkSquare = checkSquare;
    this.matedSquare = matedSquare;
    this.selectedSquare = null;
    this.legalTargets = [];
    this.render({ animate, animDurationMs });
  }

  _parseFenBoard(fen) {
    const map = new Map();
    const rows = fen.split(" ")[0].split("/");
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of rows[r] || "") {
        if (ch >= "1" && ch <= "8") {
          f += Number(ch);
        } else {
          const color = ch === ch.toUpperCase() ? "w" : "b";
          const piece = color + ch.toUpperCase();
          map.set(FILES[f] + RANKS[r], piece);
          f++;
        }
      }
    }
    return map;
  }

  _gridToSquare(r, f) {
    const file = this.orientation === "w" ? FILES[f] : FILES[7 - f];
    const rank = this.orientation === "w" ? RANKS[r] : RANKS[7 - r];
    return file + rank;
  }

  _squareToGrid(square) {
    const fi = FILES.indexOf(square[0]);
    const ri = RANKS.indexOf(square[1]);
    const x = this.orientation === "w" ? fi : 7 - fi;
    const y = this.orientation === "w" ? ri : 7 - ri;
    return { x, y };
  }

  _squareToTransform(square) {
    const { x, y } = this._squareToGrid(square);
    return `translate3d(${x * 100}%, ${y * 100}%, 0)`;
  }

  _squareToCenter(square) {
    const { x, y } = this._squareToGrid(square);
    return { x: x * 100 + 50, y: y * 100 + 50 };
  }

  _resolvePieceUrl(pieceCode) {
    const cacheKey = `${this.pieceSet}:${pieceCode}`;
    if (pieceUrlCache.has(cacheKey)) {
      return pieceUrlCache.get(cacheKey);
    }

    let url;
    if (this.pieceSet === "local") {
      url = localPiecesAvailable
        ? `./pieces/${pieceCode}.svg`
        : getCdnPieceUrl("fresca", pieceCode);
    } else {
      url = getCdnPieceUrl(this.pieceSet, pieceCode);
    }

    pieceUrlCache.set(cacheKey, url);
    return url;
  }

  _getFallbackPieceUrl(pieceCode) {
    if (this.pieceSet === "local") {
      return getCdnPieceUrl("fresca", pieceCode);
    }
    return localPiecesAvailable
      ? `./pieces/${pieceCode}.svg`
      : getCdnPieceUrl("fresca", pieceCode);
  }

  _applyPieceImageSrc(img, pieceCode) {
    const cacheKey = `${this.pieceSet}:${pieceCode}`;
    const url = this._resolvePieceUrl(pieceCode);
    if (img.dataset.resolvedSrc === url) return;

    img.dataset.resolvedSrc = url;
    img.dataset.triedFallback = "";
    img.onerror = () => {
      if (img.dataset.triedFallback) return;
      img.dataset.triedFallback = "1";
      const fb = this._getFallbackPieceUrl(pieceCode);
      if (this.pieceSet === "local") {
        localPiecesAvailable = false;
      }
      pieceUrlCache.set(cacheKey, fb);
      if (img.dataset.resolvedSrc !== fb) {
        img.dataset.resolvedSrc = fb;
        img.src = fb;
      }
    };
    img.src = url;
  }

  _refreshAllPieceSources() {
    for (const node of this.pieceNodes.values()) {
      this._applyPieceImageSrc(node.img, node.piece);
    }
  }

  _createPieceNode(pieceCode, square) {
    const el = document.createElement("div");
    el.className = "piece-node";
    el.style.transform = this._squareToTransform(square);

    const img = document.createElement("img");
    img.className = "piece-img";
    img.alt = pieceCode;
    img.draggable = false;
    this._applyPieceImageSrc(img, pieceCode);

    el.appendChild(img);
    return { el, img, piece: pieceCode, animTimer: null };
  }

  render({ animate = true, animDurationMs = null } = {}) {
    const nextPieces = this._parseFenBoard(this.fen);

    // 1. Update squares (classes, coordinates, legal hints) WITHOUT touching innerHTML
    this.squareEls.clear();
    const legalTargetSet = new Set(this.legalTargets.map((m) => m.to));

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const cell = this.gridCells[r][f];
        const sqName = this._gridToSquare(r, f);
        cell.el.dataset.square = sqName;
        this.squareEls.set(sqName, cell.el);

        const fileIdx = FILES.indexOf(sqName[0]);
        const rankIdx = RANKS.indexOf(sqName[1]);
        const isLight = (fileIdx + rankIdx) % 2 === 0;

        let cls = isLight ? "sq light" : "sq dark";
        if (this.lastMove && (this.lastMove.from === sqName || this.lastMove.to === sqName)) {
          cls += " last-move";
        }
        if (this.selectedSquare === sqName) {
          cls += " selected";
        }
        if (this.matedSquare === sqName) {
          cls += " mated-king";
        } else if (this.checkSquare === sqName) {
          cls += " in-check";
        }
        if (cell.el.className !== cls) {
          cell.el.className = cls;
        }

        if (cell.rankEl && cell.rankEl.textContent !== sqName[1]) {
          cell.rankEl.textContent = sqName[1];
        }
        if (cell.fileEl && cell.fileEl.textContent !== sqName[0]) {
          cell.fileEl.textContent = sqName[0];
        }

        if (legalTargetSet.has(sqName)) {
          const hintCls = nextPieces.has(sqName) ? "sq-hint hint-ring" : "sq-hint hint-dot";
          if (cell.hintEl.className !== hintCls) cell.hintEl.className = hintCls;
          cell.hintEl.hidden = false;
        } else if (!cell.hintEl.hidden) {
          cell.hintEl.hidden = true;
        }
      }
    }

    // 2. Update persistent badge overlay
    this._renderBadge();

    // 3. Update arrows
    this._renderArrows();

    // 4. Sync persistent piece nodes with smooth slide animation
    if (this.pieceSet === "local" && localPiecesAvailable === null) {
      if (!this._waitingProbe) {
        this._waitingProbe = true;
        probeLocalPieces().then(() => {
          this._waitingProbe = false;
          this._syncPieces(this._parseFenBoard(this.fen), { animate: false });
        });
      }
      return;
    }

    this._syncPieces(nextPieces, { animate, animDurationMs });
  }

  _syncPieces(nextPieces, { animate = true, animDurationMs = null } = {}) {
    const orientationChanged = this._orientationDirty;
    this._orientationDirty = false;

    const nextNodes = new Map();
    const availableOld = [];
    const neededNew = [];

    // Separate unchanged squares from changed squares
    for (const [sq, node] of this.pieceNodes.entries()) {
      if (nextPieces.get(sq) === node.piece) {
        nextNodes.set(sq, node);
      } else {
        availableOld.push({ sq, piece: node.piece, node });
      }
    }

    for (const [sq, piece] of nextPieces.entries()) {
      if (!nextNodes.has(sq)) {
        neededNew.push({ sq, piece });
      }
    }

    // Match disappeared pieces to appeared pieces for smooth sliding (forward, back, castling, promotion)
    const usedOld = new Set();
    const usedNew = new Set();
    const matchedMoves = [];

    // Priority 1: explicit lastMove hint (handles forward moves and promotions accurately)
    if (this.lastMove && this.lastMove.from && this.lastMove.to) {
      const oi = availableOld.findIndex((o) => o.sq === this.lastMove.from);
      const ni = neededNew.findIndex((n) => n.sq === this.lastMove.to);
      if (oi !== -1 && ni !== -1) {
        const o = availableOld[oi];
        const n = neededNew[ni];
        const samePiece = o.piece === n.piece;
        const isPromotion = o.piece[0] === n.piece[0] && o.piece[1] === "P";
        if (samePiece || isPromotion) {
          usedOld.add(oi);
          usedNew.add(ni);
          matchedMoves.push({ oldEntry: o, newEntry: n });
        }
      }
    }

    // Priority 2: nearest same-piece matching (handles Back/Undo, castling rooks, auto-replies)
    const candidatePairs = [];
    for (let oi = 0; oi < availableOld.length; oi++) {
      if (usedOld.has(oi)) continue;
      const o = availableOld[oi];
      const oGrid = this._squareToGrid(o.sq);
      for (let ni = 0; ni < neededNew.length; ni++) {
        if (usedNew.has(ni)) continue;
        const n = neededNew[ni];
        if (o.piece !== n.piece) continue;
        const nGrid = this._squareToGrid(n.sq);
        const distSq = (oGrid.x - nGrid.x) ** 2 + (oGrid.y - nGrid.y) ** 2;
        candidatePairs.push({ oi, ni, distSq });
      }
    }
    candidatePairs.sort((a, b) => a.distSq - b.distSq);
    for (const pair of candidatePairs) {
      if (usedOld.has(pair.oi) || usedNew.has(pair.ni)) continue;
      usedOld.add(pair.oi);
      usedNew.add(pair.ni);
      matchedMoves.push({
        oldEntry: availableOld[pair.oi],
        newEntry: neededNew[pair.ni],
      });
    }

    // Priority 3: un-promotion on Back (Q/R/B/N -> P of same color within 1 square)
    for (let oi = 0; oi < availableOld.length; oi++) {
      if (usedOld.has(oi)) continue;
      const o = availableOld[oi];
      const oGrid = this._squareToGrid(o.sq);
      for (let ni = 0; ni < neededNew.length; ni++) {
        if (usedNew.has(ni)) continue;
        const n = neededNew[ni];
        if (o.piece[0] !== n.piece[0]) continue;
        const isPromoPair = o.piece[1] === "P" || n.piece[1] === "P";
        if (!isPromoPair) continue;
        const nGrid = this._squareToGrid(n.sq);
        const distSq = (oGrid.x - nGrid.x) ** 2 + (oGrid.y - nGrid.y) ** 2;
        if (distSq <= 2) {
          usedOld.add(oi);
          usedNew.add(ni);
          matchedMoves.push({ oldEntry: o, newEntry: n });
          break;
        }
      }
    }

    // Animate single-step moves & castling (<= 2 moved pieces); snap on big jumps, flips, or drag-drop
    const shouldAnimate =
      animate &&
      !this._skipNextAnim &&
      !orientationChanged &&
      this.hasRenderedPieces &&
      matchedMoves.length > 0 &&
      matchedMoves.length <= 2;

    this._skipNextAnim = false;

    const effectiveDurMs = Number.isFinite(animDurationMs) && animDurationMs > 0 ? Math.round(animDurationMs) : null;
    if (effectiveDurMs !== null) {
      this.piecesLayer.style.setProperty("--piece-move-ms", `${effectiveDurMs}ms`);
      this.piecesLayer.classList.toggle("fast-playback", effectiveDurMs < 110);
    } else {
      this.piecesLayer.style.removeProperty("--piece-move-ms");
      this.piecesLayer.classList.remove("fast-playback");
    }

    if (!shouldAnimate) {
      this.piecesLayer.classList.add("no-anim");
    }

    // Remove unmatched disappeared pieces (captured pieces)
    for (let oi = 0; oi < availableOld.length; oi++) {
      if (usedOld.has(oi)) continue;
      const { node } = availableOld[oi];
      if (node.animTimer) clearTimeout(node.animTimer);
      node.el.remove();
    }

    const movingCleanupMs = Math.max(40, (effectiveDurMs ?? 170) + 20);

    // Slide matched pieces to their destination squares
    for (const { oldEntry, newEntry } of matchedMoves) {
      const node = oldEntry.node;
      if (node.piece !== newEntry.piece) {
        node.piece = newEntry.piece;
        node.img.alt = newEntry.piece;
        this._applyPieceImageSrc(node.img, newEntry.piece);
      }

      if (shouldAnimate) {
        if (node.animTimer) clearTimeout(node.animTimer);
        node.el.classList.add("piece-moving");
        node.animTimer = setTimeout(() => {
          node.el.classList.remove("piece-moving");
          node.animTimer = null;
        }, movingCleanupMs);
      } else {
        node.el.classList.remove("piece-moving");
      }

      node.el.style.transform = this._squareToTransform(newEntry.sq);
      nextNodes.set(newEntry.sq, node);
    }

    // Insert newly appeared pieces directly at destination (no slide from 0,0)
    for (let ni = 0; ni < neededNew.length; ni++) {
      if (usedNew.has(ni)) continue;
      const { sq, piece } = neededNew[ni];
      const node = this._createPieceNode(piece, sq);
      this.piecesLayer.appendChild(node.el);
      nextNodes.set(sq, node);
    }

    // Reposition unchanged pieces only when board orientation changed
    if (orientationChanged) {
      for (const [sq, node] of nextNodes.entries()) {
        node.el.style.transform = this._squareToTransform(sq);
      }
    }

    if (!shouldAnimate) {
      void this.piecesLayer.offsetWidth;
      this.piecesLayer.classList.remove("no-anim");
    }

    this.pieceNodes = nextNodes;
    this.hasRenderedPieces = true;
  }

  _renderBadge() {
    if (!this.badge || !this.badge.square) {
      this.badgeSlot.hidden = true;
    } else {
      const meta = getBadgeMeta(this.badge.type);
      this.badgeSlot.style.transform = this._squareToTransform(this.badge.square);
      this.badgeEl.className = `sq-badge ${meta.cls}`;
      if (this.badgeEl.dataset.badgeType !== this.badge.type) {
        this.badgeEl.dataset.badgeType = this.badge.type;
        this.badgeEl.innerHTML = meta.svg;
      }
      this.badgeSlot.hidden = false;
    }

    this._renderEndBadges();
  }

  _renderEndBadges() {
    if (!this.endBadgesContainer) return;
    if (!this.endBadges.length) {
      if (this.endBadgesContainer.childElementCount) {
        this.endBadgesContainer.innerHTML = "";
        this.endBadgesContainer.dataset.sig = "";
      }
      return;
    }

    const sig = this.endBadges.map((b) => `${b.square}:${b.type}:${this.orientation}`).join("|");
    if (this.endBadgesContainer.dataset.sig === sig) return;
    this.endBadgesContainer.dataset.sig = sig;
    this.endBadgesContainer.innerHTML = "";

    for (const item of this.endBadges) {
      const meta = END_BADGE_META[item.type];
      if (!meta || !item.square) continue;
      const slot = document.createElement("div");
      slot.className = "badge-slot end-badge-slot";
      slot.style.transform = this._squareToTransform(item.square);

      const badge = document.createElement("span");
      badge.className = `sq-badge end-badge ${meta.cls}`;
      badge.innerHTML = meta.svg;

      slot.appendChild(badge);
      this.endBadgesContainer.appendChild(slot);
    }
  }

  _renderArrows() {
    this.arrowSvg.innerHTML = "";
    if (!this.arrows.length) return;

    for (const arrow of this.arrows) {
      const from = this._squareToCenter(arrow.from);
      const to = this._squareToCenter(arrow.to);
      const color = arrow.color || "rgba(129, 182, 76, 0.88)";

      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const isKnight = (Math.abs(dx) === 100 && Math.abs(dy) === 200) || (Math.abs(dx) === 200 && Math.abs(dy) === 100);

      if (isKnight) {
        const midX = Math.abs(dy) > Math.abs(dx) ? from.x : to.x;
        const midY = Math.abs(dy) > Math.abs(dx) ? to.y : from.y;
        const endDx = to.x - midX;
        const endDy = to.y - midY;
        const len = Math.hypot(endDx, endDy) || 1;
        const ux = endDx / len;
        const uy = endDy / len;
        const tipX = to.x - ux * 18;
        const tipY = to.y - uy * 18;

        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", `M ${from.x} ${from.y} L ${midX} ${midY} L ${tipX} ${tipY}`);
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", color);
        path.setAttribute("stroke-width", "20");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        this.arrowSvg.appendChild(path);

        this._appendArrowHead(to.x, to.y, Math.atan2(endDy, endDx), color);
      } else {
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const startX = from.x + ux * 16;
        const startY = from.y + uy * 16;
        const endX = to.x - ux * 26;
        const endY = to.y - uy * 26;

        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", startX);
        line.setAttribute("y1", startY);
        line.setAttribute("x2", endX);
        line.setAttribute("y2", endY);
        line.setAttribute("stroke", color);
        line.setAttribute("stroke-width", "20");
        line.setAttribute("stroke-linecap", "round");
        this.arrowSvg.appendChild(line);

        this._appendArrowHead(to.x, to.y, Math.atan2(dy, dx), color);
      }
    }
  }

  _appendArrowHead(x, y, angle, color) {
    const size = 40;
    const p1x = x;
    const p1y = y;
    const p2x = x - size * Math.cos(angle - Math.PI / 6);
    const p2y = y - size * Math.sin(angle - Math.PI / 6);
    const p3x = x - size * Math.cos(angle + Math.PI / 6);
    const p3y = y - size * Math.sin(angle + Math.PI / 6);

    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    poly.setAttribute("points", `${p1x},${p1y} ${p2x},${p2y} ${p3x},${p3y}`);
    poly.setAttribute("fill", color);
    this.arrowSvg.appendChild(poly);
  }

  _cancelDrag() {
    if (!this.dragging) return;
    const { ghost, originImg } = this.dragging;
    if (ghost) ghost.remove();
    if (originImg) originImg.style.opacity = "1";
    this.dragging = null;
  }

  _onPointerDown(e, sqEl) {
    this._cancelDrag();
    if (!this.interactive) return;
    const sq = sqEl.dataset.square;

    // Click-to-move to a highlighted legal destination (keep smooth slide animation!)
    if (this.selectedSquare && this.legalTargets.some((m) => m.to === sq)) {
      const from = this.selectedSquare;
      this.selectedSquare = null;
      this.legalTargets = [];
      this.onMoveAttempt(from, sq);
      return;
    }

    const moves = this.getLegalMoves(sq) || [];
    if (!moves.length) {
      this.selectedSquare = null;
      this.legalTargets = [];
      this.render({ animate: false });
      return;
    }

    this.selectedSquare = sq;
    this.legalTargets = moves;
    this.render({ animate: false });

    // Start pointer drag using the persistent piece node
    const img = this.pieceNodes.get(sq)?.img;
    if (img) {
      const ghost = img.cloneNode(true);
      ghost.className = "piece-ghost";
      const rect = sqEl.getBoundingClientRect();
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
      document.body.appendChild(ghost);
      img.style.opacity = "0.25";
      this.dragging = { from: sq, ghost, originImg: img };
    }
  }

  _onPointerMove(e) {
    if (!this.dragging) return;
    this.dragging.ghost.style.left = `${e.clientX}px`;
    this.dragging.ghost.style.top = `${e.clientY}px`;
  }

  _onPointerUp(e) {
    if (!this.dragging) return;
    const { from, ghost, originImg } = this.dragging;
    ghost.remove();
    if (originImg) originImg.style.opacity = "1";
    this.dragging = null;

    const el = document.elementFromPoint(e.clientX, e.clientY);
    const targetSqEl = el?.closest?.(".sq");
    const to = targetSqEl?.dataset?.square;

    if (to && to !== from && this.legalTargets.some((m) => m.to === to)) {
      this.selectedSquare = null;
      this.legalTargets = [];
      // Piece was manually dragged to the target square — snap without double-sliding
      this._skipNextAnim = true;
      const moved = this.onMoveAttempt(from, to);
      if (!moved) this._skipNextAnim = false;
    }
  }
}
