/**
 * board.js — Custom responsive chessboard (CSS Grid + SVG arrow overlay + corner badges)
 * Pieces are NEVER drawn via Unicode or hand-coded SVG: loaded strictly from ./pieces/{piece}.svg
 * with optional fallback to open-source Lichess SVG sets if local files aren't added yet.
 */

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];

const BADGE_META = {
  brilliant:  { symbol: "!!", cls: "badge-brilliant" },
  great:      { symbol: "!",  cls: "badge-great" },
  best:       { symbol: "★",  cls: "badge-best" },
  excellent:  { symbol: "👍", cls: "badge-excellent" },
  good:       { symbol: "✓",  cls: "badge-good" },
  book:       { symbol: "📖", cls: "badge-book" },
  inaccuracy: { symbol: "?!", cls: "badge-inaccuracy" },
  mistake:    { symbol: "?",  cls: "badge-mistake" },
  miss:       { symbol: "✕",  cls: "badge-miss" },
  blunder:    { symbol: "??", cls: "badge-blunder" },
};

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
    this.arrows = [];     // [{ from, to, color }]
    this.checkSquare = null;

    this.selectedSquare = null;
    this.legalTargets = [];
    this.dragging = null;

    this._initDom();
  }

  _initDom() {
    this.container.innerHTML = "";
    this.squareEls = new Map();

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = document.createElement("div");
        sq.className = "sq";
        sq.dataset.gridR = String(r);
        sq.dataset.gridF = String(f);
        sq.addEventListener("pointerdown", (e) => this._onPointerDown(e, sq));
        this.container.appendChild(sq);
      }
    }

    this.arrowSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.arrowSvg.setAttribute("class", "board-arrows");
    this.arrowSvg.setAttribute("viewBox", "0 0 800 800");
    this.container.appendChild(this.arrowSvg);

    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
    window.addEventListener("pointercancel", () => this._cancelDrag());
    window.addEventListener("blur", () => this._cancelDrag());
  }

  setPieceSet(pieceSet) {
    this.pieceSet = pieceSet || "local";
    this.render();
  }

  setOrientation(color) {
    this.orientation = color === "b" ? "b" : "w";
    this.render();
  }

  flip() {
    this.setOrientation(this.orientation === "w" ? "b" : "w");
  }

  setPosition({ fen, lastMove = null, badge = null, arrows = [], checkSquare = null }) {
    this._cancelDrag();
    if (fen) this.fen = fen;
    this.lastMove = lastMove;
    this.badge = badge;
    this.arrows = arrows;
    this.checkSquare = checkSquare;
    this.selectedSquare = null;
    this.legalTargets = [];
    this.render();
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

  _squareToCenter(square) {
    const fi = FILES.indexOf(square[0]);
    const ri = RANKS.indexOf(square[1]);
    const xIndex = this.orientation === "w" ? fi : 7 - fi;
    const yIndex = this.orientation === "w" ? ri : 7 - ri;
    return { x: xIndex * 100 + 50, y: yIndex * 100 + 50 };
  }

  _pieceUrls(pieceCode) {
    const fallbackSet = this.pieceSet === "local" ? "fresca" : this.pieceSet;
    const cdnUrl = `https://raw.githubusercontent.com/lichess-org/lila/master/public/piece/${fallbackSet}/${pieceCode}.svg`;
    if (this.pieceSet === "local") {
      return { primary: `./pieces/${pieceCode}.svg`, fallback: cdnUrl };
    }
    return { primary: cdnUrl, fallback: `./pieces/${pieceCode}.svg` };
  }

  render() {
    const pieces = this._parseFenBoard(this.fen);
    const cells = this.container.querySelectorAll(".sq");
    this.squareEls.clear();

    cells.forEach((cell) => {
      const r = Number(cell.dataset.gridR);
      const f = Number(cell.dataset.gridF);
      const sqName = this._gridToSquare(r, f);
      cell.dataset.square = sqName;
      this.squareEls.set(sqName, cell);

      const fileIdx = FILES.indexOf(sqName[0]);
      const rankIdx = RANKS.indexOf(sqName[1]);
      const isLight = (fileIdx + rankIdx) % 2 === 0;

      cell.className = `sq ${isLight ? "light" : "dark"}`;
      if (this.lastMove && (this.lastMove.from === sqName || this.lastMove.to === sqName)) {
        cell.classList.add("last-move");
      }
      if (this.selectedSquare === sqName) {
        cell.classList.add("selected");
      }
      if (this.checkSquare === sqName) {
        cell.classList.add("in-check");
      }

      cell.innerHTML = "";

      // Tucked coordinates on edge squares
      if (f === 0) {
        const rankSpan = document.createElement("span");
        rankSpan.className = "coord-rank";
        rankSpan.textContent = sqName[1];
        cell.appendChild(rankSpan);
      }
      if (r === 7) {
        const fileSpan = document.createElement("span");
        fileSpan.className = "coord-file";
        fileSpan.textContent = sqName[0];
        cell.appendChild(fileSpan);
      }

      // Piece SVG image
      const pieceCode = pieces.get(sqName);
      if (pieceCode) {
        const img = document.createElement("img");
        img.className = "piece-img";
        img.alt = pieceCode;
        img.draggable = false;
        const { primary, fallback } = this._pieceUrls(pieceCode);
        img.src = primary;
        img.onerror = () => {
          if (img.dataset.triedFallback) return;
          img.dataset.triedFallback = "1";
          img.src = fallback;
        };
        cell.appendChild(img);
      }

      // Legal move indicator
      const legalMove = this.legalTargets.find((m) => m.to === sqName);
      if (legalMove) {
        const hint = document.createElement("span");
        hint.className = pieceCode ? "hint-ring" : "hint-dot";
        cell.appendChild(hint);
      }

      // Corner move classification badge
      if (this.badge && this.badge.square === sqName) {
        const meta = getBadgeMeta(this.badge.type);
        const badgeEl = document.createElement("span");
        badgeEl.className = `sq-badge ${meta.cls}`;
        badgeEl.textContent = meta.symbol;
        cell.appendChild(badgeEl);
      }
    });

    this._renderArrows();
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
        // L-shaped knight arrow (just like Chess.com mobile)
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

    // If clicking a legal destination for already selected square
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
      this.render();
      return;
    }

    this.selectedSquare = sq;
    this.legalTargets = moves;
    this.render();

    // Start pointer drag
    const img = this.squareEls.get(sq)?.querySelector(".piece-img");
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
      this.onMoveAttempt(from, to);
    }
  }
}
