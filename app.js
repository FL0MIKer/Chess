/**
 * app.js — Main entry point: 3-tab routing, mobile 2-subscreen layout,
 * Chess.com API import, Review workflow, Openings & SRS controller, Settings & JSON backup.
 */

import { loadChessJs } from "./lib/chess-loader.js";
import { ChessBoardUI, getBadgeMeta, formatSanHtml, escapeHtml } from "./board.js";
import { engine, cpToWinPercent, formatEval } from "./engine.js";
import { buildOfflineCoachComment, askGeminiCoach, clearCoachModelCache, stripMarkdown } from "./coach.js";
import { STARTER_OPENINGS, srsStore } from "./openings.js";
import { sound } from "./sound.js";

const APP_VERSION = "v28";
const SETTINGS_KEY = "chesslab_settings_v1";
const LAST_GAME_CACHE_KEY = "chesslab_last_game_v1";

const DEFAULT_SETTINGS = {
  chessUsername: "",
  theme: "dark",
  pieceSet: "local",
  soundEnabled: true,
  engineDepth: 12,
  geminiKeys: "",
  geminiBaseUrl: "",
};

const state = {
  Chess: null,
  settings: { ...DEFAULT_SETTINGS },
  activeTab: "review",
  reviewSubscreen: "board",   // mobile subscreen: 'board' | 'report'
  openingsSubscreen: "board", // mobile subscreen: 'board' | 'list'
  importModalCloseTimer: null,
  tabTransitionTimer: null,
  lastBackExitAt: 0,
  allowAppExit: false,

  // Review state
  reviewBoard: null,
  positions: [],
  currentPly: 0,
  report: null,
  currentPgn: "",
  currentGameId: null,
  analysisRunning: false,
  pendingAnalysis: false,
  linePreviewTimer: null,
  fastForwardTimer: null,
  fastForwardTargetPly: null,
  aiAbortController: null,
  aiRequestPending: false,
  openMoreMenuId: null,
  moreMenuCloseTimer: null,
  meta: { white: "Белые", black: "Чёрные", event: "" },

  // Openings state
  openingBoard: null,
  openingMode: "study", // 'study' | 'drill' | 'srs'
  colorFilter: "all",
  categoryFilter: "all",
  activeOpening: STARTER_OPENINGS[0],
  openingStep: 0,
  activeSrsCard: null,
  openingReplyPending: false,
  openingReplyTimer: null,
};

const $ = (id) => document.getElementById(id);

/* ==========================================================================
   Initialization
   ========================================================================== */

async function bootstrap() {
  loadSettings();
  applyTheme(state.settings.theme);
  sound.setEnabled(state.settings.soundEnabled);

  state.Chess = await loadChessJs();

  initBoards();
  bindNavigation();
  bindReviewControls();
  bindImportModal();
  bindOpeningsControls();
  bindSettingsControls();
  bindMoreMenus();
  bindKeyboardShortcuts();
  setupBackNavigation();

  renderOpeningsList();
  selectOpening(STARTER_OPENINGS[0]);
  updateSrsCounter();
  updateSubscreenUi();
  refreshModuleStatus();
  initReviewStartup();

  if ("serviceWorker" in navigator) {
    let reloadedForSw = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadedForSw) return;
      reloadedForSw = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    state.settings = { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    state.settings = { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const meta = $("metaThemeColor");
  if (meta) meta.setAttribute("content", theme === "dark" ? "#302E2B" : "#F3F2EE");
}

function showToast(msg, durationMs = null) {
  const text = String(msg || "");
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(showToast._t);
  const timeout = durationMs ?? (text.length > 48 ? 4600 : 2400);
  showToast._t = setTimeout(() => { el.hidden = true; }, timeout);
}

/* ==========================================================================
   Boards
   ========================================================================== */

function initBoards() {
  state.reviewBoard = new ChessBoardUI($("reviewBoard"), {
    orientation: "w",
    pieceSet: state.settings.pieceSet,
    interactive: false,
  });

  state.openingBoard = new ChessBoardUI($("openingBoard"), {
    orientation: "w",
    pieceSet: state.settings.pieceSet,
    interactive: true,
    getLegalMoves: (sq) => getOpeningLegalMoves(sq),
    onMoveAttempt: (from, to) => handleOpeningMoveAttempt(from, to),
  });
}

/* ==========================================================================
   3-Tab Navigation & Mobile Subscreen Toggle
   ========================================================================== */

function setReviewSubscreen(sub) {
  const next = sub === "report" ? "report" : "board";
  const changed = state.reviewSubscreen !== next;
  state.reviewSubscreen = next;
  const view = $("view-review");
  view.classList.toggle("subscreen-switched", changed && next === "board");
  view.dataset.subscreen = next;
  state.lastBackExitAt = 0;
  updateSubscreenUi();
}

function setOpeningsSubscreen(sub) {
  const next = sub === "list" ? "list" : "board";
  const changed = state.openingsSubscreen !== next;
  state.openingsSubscreen = next;
  const view = $("view-openings");
  view.classList.toggle("subscreen-switched", changed && next === "board");
  view.dataset.subscreen = next;
  state.lastBackExitAt = 0;
  updateSubscreenUi();
}

function updateSubscreenUi() {
  // Subscreen controls live inline inside each view (zero topbar overhead)
}

const TAB_ORDER = {
  review: 0,
  openings: 1,
  settings: 2,
};

const TAB_TRANSITION_CLASSES = [
  "tab-leaving",
  "tab-enter-from-right",
  "tab-enter-from-left",
  "tab-leave-to-left",
  "tab-leave-to-right",
];

function clearTabTransitions() {
  if (state.tabTransitionTimer) {
    clearTimeout(state.tabTransitionTimer);
    state.tabTransitionTimer = null;
  }
  document.querySelectorAll(".tab-view").forEach((v) => {
    v.classList.remove(...TAB_TRANSITION_CLASSES);
  });
}

function switchTab(tab) {
  closeAllMoreMenus();
  stopFastForward();
  if (state.activeTab === tab || !(tab in TAB_ORDER)) return;

  const prevTab = state.activeTab;
  const prevEl = $(`view-${prevTab}`);
  const nextEl = $(`view-${tab}`);
  const goingRight = TAB_ORDER[tab] > TAB_ORDER[prevTab];

  clearTabTransitions();

  state.activeTab = tab;
  state.lastBackExitAt = 0;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || !prevEl || !nextEl) {
    document.querySelectorAll(".tab-view").forEach((v) => v.classList.toggle("active", v.id === `view-${tab}`));
  } else {
    document.querySelectorAll(".tab-view").forEach((v) => {
      if (v !== nextEl) v.classList.remove("active");
    });

    prevEl.classList.add("tab-leaving", goingRight ? "tab-leave-to-left" : "tab-leave-to-right");
    nextEl.classList.add("active", goingRight ? "tab-enter-from-right" : "tab-enter-from-left");

    state.tabTransitionTimer = setTimeout(() => {
      clearTabTransitions();
    }, 260);
  }

  if (tab === "settings") refreshModuleStatus();
}

function pushHistoryGuard() {
  try {
    history.pushState({ chesslabGuard: "active" }, "");
  } catch {
    // Ignore restricted history environments
  }
}

function handleBackNavigation({ fromPopState = false } = {}) {
  const isMobile = window.innerWidth < 860;

  // 0. Close open ⋮ popover menu first
  if (state.openMoreMenuId) {
    closeAllMoreMenus();
    state.lastBackExitAt = 0;
    if (fromPopState) pushHistoryGuard();
    return true;
  }

  // 1. Close open modal or mobile slide-in subscreen ("Импорт", "Отчёт", "Дебюты — Список")
  if (isImportModalOpen()) {
    closeImportModal();
    state.lastBackExitAt = 0;
    if (fromPopState) pushHistoryGuard();
    return true;
  }

  if (isMobile && state.activeTab === "review" && state.reviewSubscreen === "report") {
    setReviewSubscreen("board");
    if (fromPopState) pushHistoryGuard();
    return true;
  }

  if (isMobile && state.activeTab === "openings" && state.openingsSubscreen === "list") {
    setOpeningsSubscreen("board");
    if (fromPopState) pushHistoryGuard();
    return true;
  }

  // 2. If on "Дебюты" or "Настройки" -> switch back to main tab "Разбор"
  if (state.activeTab !== "review") {
    switchTab("review");
    if (fromPopState) pushHistoryGuard();
    return true;
  }

  // 3. Already on main screen ("Разбор")
  if (!fromPopState) {
    // On desktop Escape, never exit the browser tab
    return false;
  }

  const now = Date.now();
  if (now - state.lastBackExitAt < 2000) {
    state.allowAppExit = true;
    history.back();
    return false;
  }

  state.lastBackExitAt = now;
  showToast("Нажмите «Назад» ещё раз для выхода", 2000);
  pushHistoryGuard();
  return true;
}

function setupBackNavigation() {
  try {
    history.replaceState({ chesslabGuard: "root" }, "");
    history.pushState({ chesslabGuard: "active" }, "");
  } catch {
    return;
  }

  window.addEventListener("popstate", () => {
    if (state.allowAppExit) return;
    handleBackNavigation({ fromPopState: true });
  });
}

function bindNavigation() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("btnOpenReport").addEventListener("click", () => setReviewSubscreen("report"));
  $("btnWatchReview").addEventListener("click", () => setReviewSubscreen("board"));
  $("btnOpenOpeningsList").addEventListener("click", () => setOpeningsSubscreen("list"));
  $("btnCloseOpeningsList").addEventListener("click", () => setOpeningsSubscreen("board"));
}

/* ==========================================================================
   Review Tab: PGN Parsing, Navigation, Analysis & Chart
   ========================================================================== */

function computeGameFingerprint(pgnText, explicitId = null) {
  if (explicitId) return String(explicitId);
  const norm = String(pgnText || "").replace(/\s+/g, " ").trim();
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `pgn:${(hash >>> 0).toString(36)}:${norm.length}`;
}

function loadCachedLastGame() {
  try {
    const raw = localStorage.getItem(LAST_GAME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.pgn) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedLastGame() {
  if (!state.currentPgn || !state.currentGameId) return;
  try {
    const payload = {
      gameId: state.currentGameId,
      username: (state.settings.chessUsername || "").trim().toLowerCase(),
      pgn: state.currentPgn,
      meta: state.meta,
      report: state.report || null,
      savedAt: Date.now(),
    };
    localStorage.setItem(LAST_GAME_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function setGameLoadingIndicator(visible, text = "Загружаю последнюю партию...") {
  const el = $("gameLoadingBanner");
  if (!el) return;
  if (visible) {
    $("gameLoadingText").textContent = text;
    el.hidden = false;
  } else {
    el.hidden = true;
  }
}

function triggerBoardRevealAnimation() {
  const targets = [$("reviewBoardStage"), document.querySelector(".report-card")];
  targets.forEach((el) => {
    if (!el) return;
    el.classList.remove("game-loaded-reveal");
    void el.offsetWidth;
    el.classList.add("game-loaded-reveal");
  });
}

function renderEmptyReviewState() {
  stopFastForward();
  stopLinePreview();
  cancelAiRequest();
  state.positions = [];
  state.report = null;
  state.currentPly = 0;
  state.currentPgn = "";
  state.currentGameId = null;
  state.meta = { white: "Белые", black: "Чёрные", event: "" };

  const startFen = new state.Chess().fen();
  state.reviewBoard.setOrientation("w");
  syncEvalBarOrientation();
  state.reviewBoard.setPosition({ fen: startFen, animate: false });

  $("reviewEmptyState").hidden = false;
  $("moveStrip").innerHTML = "";
  $("gameMatchTitle").textContent = "Нет загруженной партии";
  $("gameMetaText").textContent = "Укажи ник Chess.com или импортируй PGN";
  $("whitePlayerName").textContent = "Белые";
  $("blackPlayerName").textContent = "Чёрные";
  $("whiteAccuracy").textContent = "—";
  $("blackAccuracy").textContent = "—";
  $("whiteEstRating").textContent = "—";
  $("blackEstRating").textContent = "—";
  $("coachHeadline").textContent = "Добро пожаловать в ChessLab";
  setCoachBubbleText($("coachText"), "Укажи свой никнейм Chess.com — приложение само загрузит последнюю партию и проведёт разбор.");
  $("coachEvalPill").textContent = "0.00";
  updateEvalBar(0, null);
  updateEngineLineBar(null);
  renderBreakdownTable(null);
  renderEvalChart();
  updateReviewNavButtons();
  $("btnAskAi").disabled = true;
  $("btnShowLine").disabled = true;
}

async function fetchLatestChessComGame(username) {
  const cleanUser = encodeURIComponent(username.toLowerCase());
  const archRes = await fetch(`https://api.chess.com/pub/player/${cleanUser}/games/archives`);
  if (!archRes.ok) throw new Error("Игрок не найден на Chess.com");
  const archData = await archRes.json();
  const archives = archData.archives || [];
  if (!archives.length) throw new Error("У игрока пока нет партий");

  // Search from newest archive backwards until we find a standard chess game with PGN
  for (let i = archives.length - 1; i >= Math.max(0, archives.length - 3); i--) {
    const gamesRes = await fetch(archives[i]);
    if (!gamesRes.ok) continue;
    const gamesData = await gamesRes.json();
    const games = (gamesData.games || []).filter((g) => g.rules === "chess" && g.pgn);
    if (games.length) {
      return games[games.length - 1];
    }
  }
  throw new Error("Стандартных партий пока не найдено");
}

function buildChessComFallbackMeta(g) {
  const pgnRes = g.white?.result === "win" ? "1-0" : g.black?.result === "win" ? "0-1" : "1/2-1/2";
  return {
    white: g.white?.username,
    black: g.black?.username,
    whiteElo: g.white?.rating,
    blackElo: g.black?.rating,
    result: pgnRes,
    event: `Chess.com ${g.time_class || ""}`.trim(),
  };
}

async function initReviewStartup() {
  const username = (state.settings.chessUsername || "").trim();
  const cached = loadCachedLastGame();

  // Case 1: Username is NOT set
  if (!username) {
    if (cached && cached.pgn) {
      loadPgnIntoReview(cached.pgn, cached.meta || {}, {
        gameId: cached.gameId,
        cachedReport: cached.report,
        autoAnalyze: !cached.report,
        animateReveal: false,
      });
    } else {
      renderEmptyReviewState();
    }
    return;
  }

  const nickLower = username.toLowerCase();
  const hasMatchingCache = Boolean(cached && cached.pgn && cached.username === nickLower);

  // Immediately show cached game for instant offline-ready UI
  if (hasMatchingCache) {
    loadPgnIntoReview(cached.pgn, cached.meta || {}, {
      gameId: cached.gameId,
      cachedReport: cached.report,
      autoAnalyze: false,
      animateReveal: false,
    });
  } else {
    renderEmptyReviewState();
  }

  // Sync latest game from Chess.com
  setGameLoadingIndicator(true, "Загружаю последнюю партию...");
  try {
    const latestGame = await fetchLatestChessComGame(username);
    const latestId = computeGameFingerprint(latestGame.pgn, latestGame.url || latestGame.uuid);

    if (hasMatchingCache && cached.gameId === latestId) {
      // Same latest game — if already analyzed, keep it instantly; otherwise start auto-analysis
      if (!cached.report) {
        runFullGameAnalysis();
      }
      return;
    }

    // New game arrived!
    const loaded = loadPgnIntoReview(latestGame.pgn, buildChessComFallbackMeta(latestGame), {
      gameId: latestId,
      autoAnalyze: true,
      animateReveal: true,
    });
    if (loaded) {
      showToast("Загружена последняя партия с Chess.com");
    }
  } catch (err) {
    if (hasMatchingCache) {
      // Offline or API issue — fall back smoothly to cached game
      if (!cached.report) {
        runFullGameAnalysis();
      }
    } else {
      renderEmptyReviewState();
      showToast(err?.message || "Не удалось загрузить партию с Chess.com");
    }
  } finally {
    setGameLoadingIndicator(false);
  }
}

function applyAnalysisReportToUi(report) {
  state.positions = report.moves;
  state.report = report;

  $("whiteAccuracy").textContent = report.whiteAccuracy.toFixed(1).replace(".", ",");
  $("blackAccuracy").textContent = report.blackAccuracy.toFixed(1).replace(".", ",");
  $("whiteEstRating").textContent = String(report.whiteEstRating);
  $("blackEstRating").textContent = String(report.blackEstRating);

  renderMoveStrip();
  renderBreakdownTable(report.summary);
  goToPly(state.currentPly, false, { force: true });
}

function loadPgnIntoReview(pgnText, fallbackMeta = {}, options = {}) {
  const {
    gameId = null,
    cachedReport = null,
    autoAnalyze = true,
    animateReveal = true,
  } = options;

  stopFastForward();
  stopLinePreview();
  const chess = new state.Chess();
  try {
    chess.loadPgn(pgnText);
  } catch {
    showToast("Не удалось прочитать PGN");
    return false;
  }

  const headers = chess.header();
  const parseElo = (val) => {
    const n = Number(val);
    return Number.isFinite(n) && n > 100 ? n : null;
  };
  state.meta = {
    white: headers.White || fallbackMeta.white || "Белые",
    black: headers.Black || fallbackMeta.black || "Чёрные",
    event: headers.Event || fallbackMeta.event || "Партия",
    whiteElo: parseElo(headers.WhiteElo) ?? parseElo(fallbackMeta.whiteElo),
    blackElo: parseElo(headers.BlackElo) ?? parseElo(fallbackMeta.blackElo),
    result: headers.Result && headers.Result !== "*" ? headers.Result : (fallbackMeta.result || null),
  };

  const verboseMoves = chess.history({ verbose: true });
  const replay = new state.Chess();
  const positions = [
    {
      ply: 0,
      fen: replay.fen(),
      san: null,
      uci: null,
      from: null,
      to: null,
      color: null,
      moveNumber: 0,
      evalCp: 20,
      evalMate: null,
      classification: null,
    },
  ];

  verboseMoves.forEach((m, i) => {
    replay.move(m);
    positions.push({
      ply: i + 1,
      fen: replay.fen(),
      san: m.san,
      uci: m.from + m.to + (m.promotion || ""),
      from: m.from,
      to: m.to,
      color: m.color,
      flags: m.flags,
      captured: m.captured,
      isCheckmate: replay.isCheckmate(),
      isStalemate: replay.isStalemate(),
      inCheck: replay.inCheck(),
      moveNumber: Math.floor(i / 2) + 1,
      evalCp: 0,
      evalMate: null,
      classification: null,
    });
  });

  state.positions = positions;
  state.report = null;
  state.currentPly = 0;
  state.currentPgn = String(pgnText).trim();
  state.currentGameId = computeGameFingerprint(state.currentPgn, gameId);

  $("reviewEmptyState").hidden = true;

  const myNick = (state.settings.chessUsername || "").toLowerCase();
  const orientation = myNick && state.meta.black.toLowerCase() === myNick ? "b" : "w";
  state.reviewBoard.setOrientation(orientation);
  syncEvalBarOrientation();

  $("gameMatchTitle").textContent = `${state.meta.white} — ${state.meta.black}`;
  $("gameMetaText").textContent = `${state.meta.event} • ${Math.ceil(verboseMoves.length / 2)} ходов`;
  $("whitePlayerName").textContent = state.meta.white;
  $("blackPlayerName").textContent = state.meta.black;
  $("whiteAccuracy").textContent = "—";
  $("blackAccuracy").textContent = "—";
  $("whiteEstRating").textContent = "—";
  $("blackEstRating").textContent = "—";

  cancelAiRequest();

  const validCachedReport = cachedReport &&
    Array.isArray(cachedReport.moves) &&
    cachedReport.moves.length === positions.length;

  if (validCachedReport) {
    applyAnalysisReportToUi(cachedReport);
  } else {
    renderMoveStrip();
    renderBreakdownTable(null);
    renderEvalChart();
    goToPly(0, false, { force: true });
  }

  saveCachedLastGame();

  if (animateReveal) {
    triggerBoardRevealAnimation();
  }

  if (autoAnalyze && !validCachedReport && positions.length >= 2) {
    runFullGameAnalysis();
  }

  return true;
}

function cancelAiRequest() {
  if (state.aiAbortController) {
    state.aiAbortController.abort();
    state.aiAbortController = null;
  }
  state.aiRequestPending = false;
  const lbl = $("btnAskAiLabel");
  if (lbl) lbl.textContent = "Объяснить";
}

const KEY_MOMENT_TYPES = new Set(["brilliant", "great", "blunder", "miss", "mistake"]);

function isCurrentGameAnalyzed() {
  return Boolean(state.report) || state.positions.some((p) => Boolean(p.classification));
}

function findNextKeyMomentPly() {
  const maxPly = Math.max(0, state.positions.length - 1);
  if (state.currentPly >= maxPly) return maxPly;
  if (!isCurrentGameAnalyzed()) {
    return Math.min(maxPly, state.currentPly + 1);
  }
  for (let i = state.currentPly + 1; i <= maxPly; i++) {
    if (KEY_MOMENT_TYPES.has(state.positions[i]?.classification)) {
      return i;
    }
  }
  return maxPly;
}

function updateReviewNavButtons() {
  const hasGame = state.positions.length > 1;
  const maxPly = Math.max(0, state.positions.length - 1);
  const atStart = !hasGame || state.currentPly <= 0;
  const atEnd = !hasGame || state.currentPly >= maxPly;
  $("btnStepPrev").disabled = atStart;
  $("btnStepNext").disabled = atEnd;
  $("btnNextPrimary").disabled = atEnd;
  $("btnNextPrimary").title = isCurrentGameAnalyzed()
    ? "К следующему ключевому моменту (!!, !, ??, ✕, ?)"
    : "Следующий ход";

  const reanItem = $("menuRevReanalyze");
  const firstItem = $("menuRevFirst");
  const copyItem = $("menuRevCopyPgn");
  if (reanItem) reanItem.disabled = !hasGame || state.analysisRunning;
  if (firstItem) firstItem.disabled = atStart;
  if (copyItem) copyItem.disabled = !state.currentPgn;
}

function stopFastForward() {
  if (state.fastForwardTimer) {
    clearTimeout(state.fastForwardTimer);
    state.fastForwardTimer = null;
  }
  state.fastForwardTargetPly = null;
}

function renderFastForwardFrame(ply, { animate = true, animDurationMs = null } = {}) {
  const cur = state.positions[ply];
  if (!cur) return;
  state.currentPly = ply;
  state.reviewBoard.setPosition({
    fen: cur.fen,
    lastMove: cur.from ? { from: cur.from, to: cur.to } : null,
    badge: null,
    endBadges: [],
    arrows: [],
    checkSquare: null,
    matedSquare: null,
    animate,
    animDurationMs,
  });
  highlightActiveMoveChip();
}

function computeFastForwardStepMs(stepCount) {
  if (stepCount <= 2) return 80;
  if (stepCount === 3) return 76;
  if (stepCount === 4) return 72;
  if (stepCount === 5) return 68;
  if (stepCount === 6) return 65;
  // Long jumps (7..16 plies): accelerate down to 35-45ms so total playback <= ~650ms
  return Math.max(35, Math.min(45, Math.round(520 / stepCount)));
}

function animateToPly(targetPly) {
  if (!state.positions.length) return;
  const clamped = Math.max(0, Math.min(state.positions.length - 1, targetPly));
  const delta = clamped - state.currentPly;

  if (delta <= 1) {
    goToPly(clamped, true);
    return;
  }

  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion) {
    goToPly(clamped, true);
    return;
  }

  stopFastForward();
  stopLinePreview();
  cancelAiRequest();

  let startPly = state.currentPly;
  let snapped = false;
  if (delta > 16) {
    // Jump instantly to targetPly - 12 and smoothly fast-forward the last 12 plies
    startPly = clamped - 12;
    snapped = true;
    renderFastForwardFrame(startPly, { animate: false });
  }

  const remainingSteps = clamped - startPly;
  const stepMs = computeFastForwardStepMs(remainingSteps);
  const slideDurMs = Math.max(30, Math.round(stepMs * 0.92));

  state.fastForwardTargetPly = clamped;
  let nextPly = startPly + 1;

  const runStep = () => {
    // Abort if cancelled or target changed
    if (state.fastForwardTargetPly !== clamped) return;

    if (nextPly >= clamped) {
      // Final target ply: play one clear sound and update coach bubble, eval bar, chart & badges
      const landingDurMs = Math.min(115, stepMs + 28);
      goToPly(clamped, true, { force: true, animate: true, animDurationMs: landingDurMs });
      return;
    }

    renderFastForwardFrame(nextPly, { animate: true, animDurationMs: slideDurMs });
    nextPly++;
    state.fastForwardTimer = setTimeout(runStep, stepMs);
  };

  if (snapped) {
    // Let browser commit the snapped position before smoothly sliding the remaining 12 plies
    state.fastForwardTimer = setTimeout(runStep, 18);
  } else {
    runStep();
  }
}

function handlePrimaryNextClick() {
  if (state.fastForwardTimer && state.fastForwardTargetPly !== null) {
    const snapTarget = state.fastForwardTargetPly;
    stopFastForward();
    goToPly(snapTarget, true, { force: true, animate: false });
    return;
  }
  animateToPly(findNextKeyMomentPly());
}

function goToPly(ply, playAudio = true, { force = false, animate = true, animDurationMs = null } = {}) {
  if (!state.positions.length) return;
  stopFastForward();
  const clamped = Math.max(0, Math.min(state.positions.length - 1, ply));
  if (!force && clamped === state.currentPly) return;

  stopLinePreview();
  cancelAiRequest();
  state.currentPly = clamped;
  const cur = state.positions[clamped];

  const arrows = [];
  if (cur.bestUci && cur.classification && ["inaccuracy", "mistake", "blunder", "miss"].includes(cur.classification)) {
    arrows.push({
      from: cur.bestUci.slice(0, 2),
      to: cur.bestUci.slice(2, 4),
      color: "rgba(129, 182, 76, 0.88)",
    });
  }

  const temp = new state.Chess(cur.fen);
  let checkSquare = null;
  let matedSquare = null;
  const endBadges = [];
  const isMate = Boolean(cur.isCheckmate || (cur.san && cur.san.endsWith("#")) || temp.isCheckmate());

  if (isMate || temp.inCheck()) {
    let whiteKingSq = null;
    let blackKingSq = null;
    for (const row of temp.board()) {
      for (const cell of row) {
        if (cell && cell.type === "k") {
          if (cell.color === "w") whiteKingSq = cell.square;
          else blackKingSq = cell.square;
        }
      }
    }

    const sideToMove = temp.turn();
    if (isMate) {
      const loserKingSq = sideToMove === "w" ? whiteKingSq : blackKingSq;
      const winnerKingSq = sideToMove === "w" ? blackKingSq : whiteKingSq;
      matedSquare = loserKingSq;
      if (loserKingSq) endBadges.push({ square: loserKingSq, type: "loss" });
      if (winnerKingSq) endBadges.push({ square: winnerKingSq, type: "win" });
    } else if (temp.inCheck()) {
      checkSquare = sideToMove === "w" ? whiteKingSq : blackKingSq;
    }
  }

  state.reviewBoard.setPosition({
    fen: cur.fen,
    lastMove: cur.from ? { from: cur.from, to: cur.to } : null,
    badge: cur.classification && cur.to ? { square: cur.to, type: cur.classification } : null,
    endBadges,
    arrows,
    checkSquare,
    matedSquare,
    animate,
    animDurationMs,
  });

  if (playAudio && clamped > 0) {
    sound.playForMove(cur);
  }

  updateEvalBar(cur.evalCp ?? 0, cur.evalMate);
  updateCoachBubble(cur);
  updateReviewNavButtons();
  highlightActiveMoveChip();
  renderEvalChart();
}

function syncEvalBarOrientation() {
  const wrap = $("evalBarWrap") || $("evalBarWhite")?.parentElement;
  if (!wrap || !state.reviewBoard) return;
  wrap.classList.toggle("flipped", state.reviewBoard.orientation === "b");
}

function uciLineToSan(startFen, uciList, maxPlies = 5) {
  if (!startFen || !Array.isArray(uciList) || !uciList.length) return [];
  const sanMoves = [];
  try {
    const temp = new state.Chess(startFen);
    for (const uci of uciList.slice(0, maxPlies)) {
      if (!uci || uci.length < 4) break;
      const mv = temp.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] || "q",
      });
      if (!mv) break;
      sanMoves.push(mv.san);
    }
  } catch {
    // Stop on invalid/partial PV move
  }
  return sanMoves;
}

function updateEvalBar(cpWhite, mateWhite = null) {
  const cp = Number.isFinite(cpWhite) ? cpWhite : 0;
  const hasMate = mateWhite !== null && mateWhite !== undefined;
  const winPct = cpToWinPercent(cp, hasMate ? mateWhite : null);

  const whiteBar = $("evalBarWhite");
  if (whiteBar) {
    whiteBar.style.width = `${winPct.toFixed(1)}%`;
  }

  let barText;
  if (hasMate) {
    barText = `M${Math.abs(mateWhite)}`;
  } else if (Math.abs(cp) >= 1000) {
    barText = String(Math.round(Math.abs(cp) / 100));
  } else {
    barText = (Math.abs(cp) / 100).toFixed(1);
  }

  const whiteAhead = hasMate ? (mateWhite === 0 ? cp >= 0 : mateWhite > 0) : cp >= 0;
  const labelEl = $("evalBarLabel");
  if (labelEl) {
    labelEl.textContent = barText;
    labelEl.classList.toggle("on-white", whiteAhead);
    labelEl.classList.toggle("on-black", !whiteAhead);
  }

  $("coachEvalPill").textContent = formatEval(cp, hasMate ? mateWhite : null);
}

function getDisplayEngineLine(moveData) {
  if (!moveData) return null;

  const isErrorMove = ["inaccuracy", "mistake", "blunder", "miss"].includes(moveData.classification);
  const hasPunish = Array.isArray(moveData.punishmentPv) && moveData.punishmentPv.length > 0;
  const hasBest = state.currentPly > 0 && Array.isArray(moveData.bestPv) && moveData.bestPv.length > 0;
  const hasPly0Pv = state.currentPly === 0 && Array.isArray(moveData.pv) && moveData.pv.length > 0;

  if (isErrorMove && hasPunish) {
    const startFen = moveData.fen;
    const sanList = moveData.punishmentPvSan?.length
      ? moveData.punishmentPvSan
      : uciLineToSan(startFen, moveData.punishmentPv, 5);
    return {
      mode: "punish",
      label: "Наказание",
      evalText: formatEval(moveData.evalCp ?? 0, moveData.evalMate),
      startFen,
      startColor: moveData.color === "w" ? "b" : "w",
      uciList: moveData.punishmentPv.slice(0, 5),
      sanList: sanList.slice(0, 5),
      arrowColor: "rgba(230, 86, 62, 0.85)",
    };
  }

  if (hasBest) {
    const startFen = state.positions[state.currentPly - 1]?.fen;
    const sanList = moveData.bestPvSan?.length
      ? moveData.bestPvSan
      : uciLineToSan(startFen, moveData.bestPv, 5);
    return {
      mode: "best",
      label: "Лучшее",
      evalText: formatEval(moveData.evalBeforeCp ?? moveData.evalCp ?? 0, moveData.evalBeforeMate ?? moveData.evalMate),
      startFen,
      startColor: moveData.color || "w",
      uciList: moveData.bestPv.slice(0, 5),
      sanList: sanList.slice(0, 5),
      arrowColor: "rgba(129, 182, 76, 0.9)",
    };
  }

  if (hasPunish) {
    const startFen = moveData.fen;
    const sanList = moveData.punishmentPvSan?.length
      ? moveData.punishmentPvSan
      : uciLineToSan(startFen, moveData.punishmentPv, 5);
    return {
      mode: "best",
      label: "Лучшее",
      evalText: formatEval(moveData.evalCp ?? 0, moveData.evalMate),
      startFen,
      startColor: moveData.color === "w" ? "b" : "w",
      uciList: moveData.punishmentPv.slice(0, 5),
      sanList: sanList.slice(0, 5),
      arrowColor: "rgba(129, 182, 76, 0.9)",
    };
  }

  if (hasPly0Pv) {
    const startFen = moveData.fen;
    const sanList = moveData.pvSan?.length
      ? moveData.pvSan
      : uciLineToSan(startFen, moveData.pv, 5);
    return {
      mode: "best",
      label: "Лучшее",
      evalText: formatEval(moveData.evalCp ?? 0, moveData.evalMate),
      startFen,
      startColor: "w",
      uciList: moveData.pv.slice(0, 5),
      sanList: sanList.slice(0, 5),
      arrowColor: "rgba(129, 182, 76, 0.9)",
    };
  }

  return null;
}

function updateEngineLineBar(moveData) {
  const bar = $("engineLineBar");
  const tagEl = $("engineLineTag");
  const evalEl = $("engineLineEval");
  const movesEl = $("engineLineMoves");

  const line = getDisplayEngineLine(moveData);
  if (!line || !line.sanList.length) {
    bar.disabled = true;
    bar.classList.remove("is-punish");
    tagEl.textContent = "Лучшее";
    evalEl.textContent = state.report ? formatEval(moveData?.evalCp ?? 0, moveData?.evalMate) : "—";
    movesEl.textContent = state.report ? "Конечная позиция" : "Открой «Отчёт» и нажми «Анализ»";
    return;
  }

  bar.disabled = false;
  bar.classList.toggle("is-punish", line.mode === "punish");
  tagEl.textContent = line.label;
  evalEl.textContent = line.evalText;

  let side = line.startColor;
  movesEl.innerHTML = line.sanList
    .map((san) => {
      const html = `<span class="pv-move">${formatSanHtml(san, side)}</span>`;
      side = side === "w" ? "b" : "w";
      return html;
    })
    .join(" ");
}

function setCoachBubbleText(el, text) {
  if (!el) return;
  el.textContent = stripMarkdown(text);
  el.scrollTop = 0;
}

function updateCoachBubble(moveData) {
  const badgeEl = $("coachMoveBadge");
  const prevFen = state.currentPly > 0 ? state.positions[state.currentPly - 1]?.fen : null;
  const offline = buildOfflineCoachComment(moveData, { Chess: state.Chess, prevFen });

  const cls = moveData.classification || "book";
  const meta = getBadgeMeta(cls);
  badgeEl.className = `inline-badge ${meta.cls}`;
  badgeEl.innerHTML = meta.svg;

  $("coachHeadline").innerHTML = offline.headlineHtml || escapeHtml(offline.headline);
  setCoachBubbleText($("coachText"), moveData.aiExplanation || offline.text);

  updateEngineLineBar(moveData);

  // Buttons stay fixed in bottom dock — toggle disabled state only (zero layout shift)
  const line = getDisplayEngineLine(moveData);
  $("btnShowLine").disabled = !line;
  $("btnAskAi").disabled = !moveData.classification;
}

function renderMoveStrip() {
  const strip = $("moveStrip");
  strip.innerHTML = "";

  for (let i = 1; i < state.positions.length; i++) {
    const pos = state.positions[i];
    if (pos.color === "w") {
      const num = document.createElement("span");
      num.className = "move-num";
      num.textContent = `${pos.moveNumber}.`;
      strip.appendChild(num);
    }

    const chip = document.createElement("button");
    chip.className = "move-chip";
    chip.dataset.ply = String(i);

    const dotHtml = pos.classification && ["brilliant", "great", "best", "book", "inaccuracy", "mistake", "miss", "blunder"].includes(pos.classification)
      ? `<span class="move-dot badge-${pos.classification}"></span>`
      : "";
    chip.innerHTML = `${dotHtml}${formatSanHtml(pos.san, pos.color)}`;

    chip.addEventListener("click", () => goToPly(i, true));
    strip.appendChild(chip);
  }
}

function highlightActiveMoveChip() {
  const strip = $("moveStrip");
  let activeChip = null;

  strip.querySelectorAll(".move-chip").forEach((chip) => {
    const active = Number(chip.dataset.ply) === state.currentPly;
    chip.classList.toggle("active", active);
    if (active) activeChip = chip;
  });

  // Auto-scroll strictly via moveStrip.scrollLeft so viewport never jumps
  if (activeChip) {
    const targetLeft = activeChip.offsetLeft - (strip.clientWidth - activeChip.offsetWidth) / 2;
    strip.scrollLeft = Math.max(0, targetLeft);
  } else if (state.currentPly === 0) {
    strip.scrollLeft = 0;
  }
}

function renderEvalChart() {
  const svg = $("evalChartSvg");
  const W = 360;
  const H = 96;
  const n = state.positions.length;
  if (n < 2) {
    svg.innerHTML = "";
    return;
  }

  const pts = state.positions.map((pos, i) => {
    const x = (i / (n - 1)) * W;
    const win = cpToWinPercent(pos.evalCp ?? 0, pos.evalMate);
    const y = H - (win / 100) * H;
    return { x, y, i, cls: pos.classification };
  });

  const areaPath = [
    `M 0 ${H}`,
    ...pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`),
    `L ${W} ${H} Z`,
  ].join(" ");

  const curPt = pts[state.currentPly] || pts[0];

  const chartDotColors = {
    brilliant: "#1BADA6",
    great: "#5C8BB0",
    mistake: "#E6912C",
    miss: "#FF7769",
    blunder: "#CA3431",
  };
  const dotsMarkup = pts
    .filter((p) => chartDotColors[p.cls])
    .map((p) => {
      const fill = chartDotColors[p.cls];
      return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${fill}" stroke="#fff" stroke-width="1.2" />`;
    })
    .join("");

  svg.innerHTML = `
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="rgba(255,255,255,0.22)" stroke-dasharray="3 3"/>
    <path d="${areaPath}" fill="rgba(245, 244, 238, 0.92)"/>
    <line x1="${curPt.x.toFixed(1)}" y1="0" x2="${curPt.x.toFixed(1)}" y2="${H}" stroke="#81B64C" stroke-width="2"/>
    ${dotsMarkup}
  `;

  svg.onclick = (e) => {
    const rect = svg.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const idx = Math.round(ratio * (n - 1));
    goToPly(idx, true);
    if (window.innerWidth < 860) {
      setReviewSubscreen("board");
    }
  };
}

function renderBreakdownTable(summary) {
  const rows = [
    { key: "brilliant",  label: "Блестящий ход" },
    { key: "great",      label: "Замечательный" },
    { key: "best",       label: "Лучший" },
    { key: "excellent",  label: "Отлично" },
    { key: "good",       label: "Хорошо" },
    { key: "book",       label: "Теория" },
    { key: "inaccuracy", label: "Неточность" },
    { key: "mistake",    label: "Ошибка" },
    { key: "miss",       label: "Упущенная возможность" },
    { key: "blunder",    label: "Зевок" },
  ];

  const container = $("breakdownTable");
  container.innerHTML = rows
    .map((r) => {
      const meta = getBadgeMeta(r.key);
      const wVal = summary ? summary.w[r.key] : "—";
      const bVal = summary ? summary.b[r.key] : "—";
      return `
        <div class="bd-row">
          <span>${r.label}</span>
          <span class="bd-num">${wVal}</span>
          <span class="bd-icon-cell"><span class="inline-badge ${meta.cls}">${meta.svg}</span></span>
          <span class="bd-num">${bVal}</span>
        </div>
      `;
    })
    .join("");
}

async function runFullGameAnalysis({ silentStart = false } = {}) {
  if (state.positions.length < 2) return;
  if (state.analysisRunning) {
    state.pendingAnalysis = true;
    return;
  }

  const targetGameId = state.currentGameId;
  const targetPositions = state.positions.map((p) => ({ ...p }));
  const targetMeta = { ...state.meta };

  const banner = $("analysisBanner");
  const reportProg = $("reportAnalysisProgress");
  state.analysisRunning = true;
  state.pendingAnalysis = false;
  banner.hidden = false;
  if (reportProg) reportProg.hidden = false;
  $("analysisPercent").textContent = "0%";
  $("analysisProgressBar").style.width = "0%";
  $("analysisStatusText").textContent = "Анализ Stockfish...";
  if ($("reportAnalysisText")) $("reportAnalysisText").textContent = "Анализ: 0%";
  if ($("reportAnalysisBar")) $("reportAnalysisBar").style.width = "0%";
  updateReviewNavButtons();

  try {
    const report = await engine.analyzeGame(targetPositions, {
      depth: Number(state.settings.engineDepth) || 12,
      whiteElo: targetMeta.whiteElo,
      blackElo: targetMeta.blackElo,
      result: targetMeta.result,
      onProgress: (pct, cur, total) => {
        if (state.currentGameId !== targetGameId) return;
        $("analysisPercent").textContent = `${pct}%`;
        $("analysisProgressBar").style.width = `${pct}%`;
        $("analysisStatusText").textContent = `Анализ хода ${cur} из ${total}...`;
        if ($("reportAnalysisText")) $("reportAnalysisText").textContent = `Анализ: ${pct}%`;
        if ($("reportAnalysisBar")) $("reportAnalysisBar").style.width = `${pct}%`;
      },
    });

    // Discard stale results if another game was loaded while Stockfish was running
    if (state.currentGameId !== targetGameId) return;

    report.moves.forEach((m, idx) => {
      if (idx === 0) {
        if (m.pv?.length) {
          m.pvSan = uciLineToSan(m.fen, m.pv, 5);
        }
      } else {
        const prevFen = report.moves[idx - 1].fen;
        if (m.bestPv?.length) {
          m.bestPvSan = uciLineToSan(prevFen, m.bestPv, 5);
        }
        if (m.punishmentPv?.length) {
          m.punishmentPvSan = uciLineToSan(m.fen, m.punishmentPv, 5);
        }
        if (m.bestUci) {
          const bestFromUci = uciLineToSan(prevFen, [m.bestUci], 1)[0];
          if (bestFromUci) m.bestSan = bestFromUci;
        } else if (m.bestPvSan?.length) {
          m.bestSan = m.bestPvSan[0];
        }
      }
    });

    applyAnalysisReportToUi(report);
    saveCachedLastGame();

    if (!silentStart) {
      if (report.engineMode === "fallback-heuristic") {
        showToast("Демо-анализ завершён (добавь Stockfish в lib/)");
      } else {
        showToast("Анализ партии готов!");
      }
    }
  } finally {
    state.analysisRunning = false;
    banner.hidden = true;
    if (reportProg) reportProg.hidden = true;
    updateReviewNavButtons();

    if (state.pendingAnalysis) {
      state.pendingAnalysis = false;
      if (state.positions.length >= 2 && !state.report) {
        setTimeout(() => runFullGameAnalysis(), 50);
      }
    }
  }
}

function stopLinePreview() {
  if (state.linePreviewTimer) {
    clearInterval(state.linePreviewTimer);
    state.linePreviewTimer = null;
  }
}

function playPunishmentLine() {
  stopFastForward();
  stopLinePreview();
  const cur = state.positions[state.currentPly];
  const line = getDisplayEngineLine(cur);
  if (!line || !line.uciList.length || !line.startFen) return;

  const pv = line.uciList;
  const arrowColor = line.arrowColor;
  const temp = new state.Chess(line.startFen);
  let step = 0;

  showToast(line.mode === "punish" ? "Показываю вариант наказания..." : "Показываю лучший вариант...");
  state.linePreviewTimer = setInterval(() => {
    if (step >= pv.length) {
      stopLinePreview();
      return;
    }
    const uci = pv[step++];
    const mv = temp.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || "q" });
    if (!mv) {
      stopLinePreview();
      return;
    }
    state.reviewBoard.setPosition({
      fen: temp.fen(),
      lastMove: { from: mv.from, to: mv.to },
      arrows: [{ from: mv.from, to: mv.to, color: arrowColor }],
    });
    sound.playForMove(mv);
  }, 750);
}

async function copyCurrentPgn() {
  if (!state.currentPgn) {
    showToast("Нет загруженной партии");
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(state.currentPgn);
      showToast("PGN скопирован!");
      return;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = state.currentPgn;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("PGN скопирован!");
  } catch {
    showToast("Не удалось скопировать PGN");
  }
}

function closeAllMoreMenus() {
  const menus = [
    { menu: $("reviewMoreMenu"), btn: $("btnReviewMore") },
    { menu: $("openingMoreMenu"), btn: $("btnOpeningMore") },
  ];
  state.openMoreMenuId = null;
  if (state.moreMenuCloseTimer) {
    clearTimeout(state.moreMenuCloseTimer);
    state.moreMenuCloseTimer = null;
  }
  menus.forEach(({ menu, btn }) => {
    if (btn) btn.setAttribute("aria-expanded", "false");
    if (!menu || menu.hidden) return;
    menu.classList.remove("is-open");
  });
  state.moreMenuCloseTimer = setTimeout(() => {
    state.moreMenuCloseTimer = null;
    menus.forEach(({ menu }) => {
      if (menu && !menu.classList.contains("is-open")) {
        menu.hidden = true;
      }
    });
  }, 180);
}

function toggleMoreMenu(menuId, btnId) {
  const menu = $(menuId);
  const btn = $(btnId);
  if (!menu || !btn) return;

  const isAlreadyOpen = state.openMoreMenuId === menuId && !menu.hidden && menu.classList.contains("is-open");
  closeAllMoreMenus();
  if (isAlreadyOpen) return;

  if (state.moreMenuCloseTimer) {
    clearTimeout(state.moreMenuCloseTimer);
    state.moreMenuCloseTimer = null;
  }
  state.openMoreMenuId = menuId;
  btn.setAttribute("aria-expanded", "true");
  menu.hidden = false;
  void menu.offsetWidth;
  menu.classList.add("is-open");
}

function bindMoreMenus() {
  $("btnReviewMore").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMoreMenu("reviewMoreMenu", "btnReviewMore");
  });
  $("btnOpeningMore").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMoreMenu("openingMoreMenu", "btnOpeningMore");
  });

  // Review ⋮ actions
  $("menuRevFlip").addEventListener("click", () => {
    closeAllMoreMenus();
    state.reviewBoard.flip();
    syncEvalBarOrientation();
  });
  $("menuRevImport").addEventListener("click", () => {
    closeAllMoreMenus();
    openImportModal();
  });
  $("menuRevReanalyze").addEventListener("click", () => {
    closeAllMoreMenus();
    if (state.positions.length < 2) return;
    state.report = null;
    runFullGameAnalysis();
  });
  $("menuRevFirst").addEventListener("click", () => {
    closeAllMoreMenus();
    goToPly(0, false);
  });
  $("menuRevCopyPgn").addEventListener("click", () => {
    closeAllMoreMenus();
    copyCurrentPgn();
  });

  // Openings ⋮ actions
  $("menuOpFlip").addEventListener("click", () => {
    closeAllMoreMenus();
    state.openingBoard.flip();
  });
  $("menuOpReset").addEventListener("click", () => {
    closeAllMoreMenus();
    if (state.openingMode === "srs") startNextSrsCard();
    else selectOpening(state.activeOpening);
  });

  // Close popover when clicking anywhere outside
  document.addEventListener("click", (e) => {
    if (!state.openMoreMenuId) return;
    if (e.target.closest(".more-menu-wrap")) return;
    closeAllMoreMenus();
  });
}

function bindReviewControls() {
  $("btnStepPrev").addEventListener("click", () => goToPly(state.currentPly - 1, true));
  $("btnStepNext").addEventListener("click", () => goToPly(state.currentPly + 1, true));
  $("btnNextPrimary").addEventListener("click", () => handlePrimaryNextClick());
  $("btnEmptyImport").addEventListener("click", openImportModal);
  $("btnShowLine").addEventListener("click", () => playPunishmentLine());
  $("engineLineBar").addEventListener("click", () => playPunishmentLine());

  $("btnAskAi").addEventListener("click", async () => {
    if (state.aiRequestPending) return;
    const cur = state.positions[state.currentPly];
    if (!cur || !cur.classification) return;

    const prevFen = state.currentPly > 0 ? state.positions[state.currentPly - 1]?.fen : null;
    if (prevFen && cur.bestPv?.length && !cur.bestPvSan?.length) {
      cur.bestPvSan = uciLineToSan(prevFen, cur.bestPv, 5);
    }
    if (cur.punishmentPv?.length && !cur.punishmentPvSan?.length) {
      cur.punishmentPvSan = uciLineToSan(cur.fen, cur.punishmentPv, 5);
    }

    const btn = $("btnAskAi");
    const lbl = $("btnAskAiLabel");
    const controller = new AbortController();
    state.aiAbortController = controller;
    state.aiRequestPending = true;
    btn.disabled = true;
    lbl.textContent = "Думаю...";

    try {
      const res = await askGeminiCoach(cur, state.settings, { signal: controller.signal });
      if (controller.signal.aborted) return;
      cur.aiExplanation = stripMarkdown(res.text);
      if (state.positions[state.currentPly] === cur) {
        setCoachBubbleText($("coachText"), cur.aiExplanation);
      }
      showToast(`Объяснил ${res.model}`);
    } catch (err) {
      if (err?.name === "AbortError") return;
      showToast(err?.message || "Ошибка Gemini API");
    } finally {
      if (state.aiAbortController === controller) {
        state.aiAbortController = null;
      }
      state.aiRequestPending = false;
      lbl.textContent = "Объяснить";
      const activeMove = state.positions[state.currentPly];
      btn.disabled = !activeMove?.classification;
    }
  });
}

/* ==========================================================================
   Chess.com Public API Import + PGN Modal
   ========================================================================== */

function isImportModalOpen() {
  const modal = $("importModal");
  return Boolean(modal && !modal.hidden && modal.classList.contains("is-open"));
}

function openImportModal() {
  const modal = $("importModal");
  if (!modal) return;
  if (state.importModalCloseTimer) {
    clearTimeout(state.importModalCloseTimer);
    state.importModalCloseTimer = null;
  }
  $("importUsernameInput").value = state.settings.chessUsername || "";
  modal.hidden = false;
  void modal.offsetWidth;
  modal.classList.add("is-open");
  state.lastBackExitAt = 0;

  if (state.settings.chessUsername && !$("chessComGamesList").children.length) {
    fetchChessComGames(state.settings.chessUsername);
  }
}

function closeImportModal() {
  const modal = $("importModal");
  if (!modal || modal.hidden) return;
  modal.classList.remove("is-open");
  if (state.importModalCloseTimer) {
    clearTimeout(state.importModalCloseTimer);
  }
  state.importModalCloseTimer = setTimeout(() => {
    state.importModalCloseTimer = null;
    if (!modal.classList.contains("is-open")) {
      modal.hidden = true;
    }
  }, 210);
}

function bindImportModal() {
  const modal = $("importModal");
  $("btnOpenImport").addEventListener("click", openImportModal);
  $("btnReportImport").addEventListener("click", openImportModal);
  $("btnCloseImport").addEventListener("click", closeImportModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeImportModal();
  });

  document.querySelectorAll("[data-import-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.importTab;
      document.querySelectorAll("[data-import-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      $("importPanelChessCom").classList.toggle("active", target === "chesscom");
      $("importPanelPgn").classList.toggle("active", target === "pgn");
    });
  });

  $("btnFetchGames").addEventListener("click", () => {
    const user = $("importUsernameInput").value.trim();
    if (!user) return showToast("Введи ник Chess.com");
    state.settings.chessUsername = user;
    saveSettings();
    $("setChessUsername").value = user;
    fetchChessComGames(user);
  });

  $("btnLoadPgn").addEventListener("click", () => {
    const pgn = $("pgnPasteInput").value.trim();
    if (!pgn) return showToast("Вставь PGN");
    if (loadPgnIntoReview(pgn, {}, { autoAnalyze: true, animateReveal: true })) {
      closeImportModal();
      switchTab("review");
      setReviewSubscreen("board");
      showToast("Партия загружена — запускаю анализ...");
    }
  });
}

async function fetchChessComGames(username) {
  const statusEl = $("chessComGamesStatus");
  const listEl = $("chessComGamesList");
  statusEl.textContent = "Загружаю архив партий...";
  listEl.innerHTML = "";

  try {
    const cleanUser = encodeURIComponent(username.toLowerCase());
    const archRes = await fetch(`https://api.chess.com/pub/player/${cleanUser}/games/archives`);
    if (!archRes.ok) throw new Error("Игрок не найден на Chess.com");
    const archData = await archRes.json();
    const archives = archData.archives || [];
    if (!archives.length) throw new Error("У игрока пока нет партий");

    const latestUrl = archives[archives.length - 1];
    const gamesRes = await fetch(latestUrl);
    const gamesData = await gamesRes.json();
    const games = (gamesData.games || [])
      .filter((g) => g.rules === "chess")
      .slice(-15)
      .reverse();

    statusEl.textContent = games.length
      ? `Найдено стандартных партий: ${games.length}`
      : "Стандартных партий за последний месяц не найдено";

    games.forEach((g) => {
      const isWhite = g.white?.username?.toLowerCase() === username.toLowerCase();
      const me = isWhite ? g.white : g.black;
      const opp = isWhite ? g.black : g.white;
      const resCode = me?.result === "win" ? "win" : ["agreed", "repetition", "stalemate", "insufficient", "timevsinsufficient"].includes(me?.result) ? "draw" : "loss";
      const resChar = resCode === "win" ? "+" : resCode === "draw" ? "=" : "−";

      const row = document.createElement("button");
      row.className = "game-row";
      row.innerHTML = `
        <div class="game-row-info">
          <strong>${opp?.username || "Соперник"} (${opp?.rating || "?"})</strong>
          <span>${g.time_class || "chess"} • ${isWhite ? "Белыми" : "Чёрными"} • ${new Date((g.end_time || 0) * 1000).toLocaleDateString("ru-RU")}</span>
        </div>
        <span class="result-badge res-${resCode}">${resChar}</span>
      `;
      row.addEventListener("click", () => {
        if (!g.pgn) return showToast("У этой партии нет PGN");
        const gameId = computeGameFingerprint(g.pgn, g.url || g.uuid);
        const cached = loadCachedLastGame();
        const matchingReport = cached && cached.gameId === gameId ? cached.report : null;
        loadPgnIntoReview(g.pgn, buildChessComFallbackMeta(g), {
          gameId,
          cachedReport: matchingReport,
          autoAnalyze: !matchingReport,
          animateReveal: true,
        });
        closeImportModal();
        switchTab("review");
        setReviewSubscreen("board");
        showToast(matchingReport ? "Загружен готовый разбор" : "Партия импортирована — запускаю анализ...");
      });
      listEl.appendChild(row);
    });
  } catch (err) {
    statusEl.textContent = err.message || "Ошибка загрузки с Chess.com";
  }
}

/* ==========================================================================
   Openings & Traps Trainer + SRS
   ========================================================================== */

function bindOpeningsControls() {
  document.querySelectorAll("[data-opening-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.openingMode = btn.dataset.openingMode;
      document.querySelectorAll("[data-opening-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      if (state.openingMode === "srs") {
        startNextSrsCard();
      } else {
        selectOpening(state.activeOpening);
      }
    });
  });

  document.querySelectorAll("[data-color-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.colorFilter = btn.dataset.colorFilter;
      document.querySelectorAll("[data-color-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      renderOpeningsList();
    });
  });

  document.querySelectorAll("[data-category-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.categoryFilter = btn.dataset.categoryFilter;
      document.querySelectorAll("[data-category-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      renderOpeningsList();
    });
  });

  $("btnOpPrev").addEventListener("click", () => {
    if (state.openingMode === "study" && state.openingStep > 0) {
      state.openingStep--;
      renderOpeningPosition(true);
    }
  });
  $("btnOpNext").addEventListener("click", () => {
    if (state.openingMode === "study") {
      if (state.openingStep < state.activeOpening.steps.length) {
        state.openingStep++;
        renderOpeningPosition(true);
      } else {
        showToast("Линия пройдена! Переключись на «Проверка»");
      }
    } else if (state.openingMode === "srs") {
      startNextSrsCard();
    }
  });
  $("btnOpeningHint").addEventListener("click", () => showOpeningHint());
}

function formatFullMovesRu(plies) {
  const full = Math.ceil(plies / 2);
  const mod10 = full % 10;
  const mod100 = full % 100;
  if (mod10 === 1 && mod100 !== 11) return `${full} ход`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${full} хода`;
  return `${full} ходов`;
}

function renderOpeningsList() {
  const list = $("openingsList");
  list.innerHTML = "";

  const filtered = STARTER_OPENINGS.filter((o) => {
    const colorOk = state.colorFilter === "all" || o.color === state.colorFilter;
    const catOk = state.categoryFilter === "all" || o.categoryKey === state.categoryFilter;
    return colorOk && catOk;
  });

  const countBadge = $("openingsCountBadge");
  if (countBadge) countBadge.textContent = `(${filtered.length})`;

  if (!filtered.length) {
    list.innerHTML = '<div class="openings-empty">По выбранным фильтрам дебютов не найдено.</div>';
    return;
  }

  filtered.forEach((op) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `opening-item ${state.activeOpening?.id === op.id ? "active" : ""}`;
    const catClass = op.categoryKey ? `cat-${op.categoryKey}` : "";
    item.innerHTML = `
      <div class="opening-card-main">
        <div class="opening-card-top">
          <span class="opening-title">${escapeHtml(op.name)}</span>
          <span class="color-tag ${op.color}">${op.color === "w" ? "Белые" : "Чёрные"}</span>
        </div>
        <div class="opening-desc">${escapeHtml(op.description)}</div>
        <div class="opening-meta-row">
          <span class="cat-badge ${catClass}">${escapeHtml(op.category)}</span>
          <span class="opening-moves-count">${formatFullMovesRu(op.steps.length)} (${op.steps.length} пх)</span>
        </div>
      </div>
    `;
    item.addEventListener("click", () => {
      if (state.openingMode === "srs") {
        state.openingMode = "study";
        document.querySelectorAll("[data-opening-mode]").forEach((b) =>
          b.classList.toggle("active", b.dataset.openingMode === "study")
        );
      }
      selectOpening(op);
      renderOpeningsList();
      if (window.innerWidth < 860) {
        setOpeningsSubscreen("board");
      }
    });
    list.appendChild(item);
  });
}

function clearOpeningReplyLock() {
  if (state.openingReplyTimer) {
    clearTimeout(state.openingReplyTimer);
    state.openingReplyTimer = null;
  }
  state.openingReplyPending = false;
}

function selectOpening(opening) {
  clearOpeningReplyLock();
  state.activeOpening = opening;
  state.openingStep = 0;
  state.activeSrsCard = null;
  state.openingBoard.setOrientation(opening.color);

  if (state.openingMode === "drill" && opening.color === "b") {
    state.openingStep = 1;
  }
  renderOpeningPosition(false);
}

function buildOpeningChessAt(stepCount) {
  const chess = new state.Chess();
  const op = state.activeOpening;
  let lastMv = null;
  for (let i = 0; i < stepCount && i < op.steps.length; i++) {
    lastMv = chess.move(op.steps[i].san);
  }
  return { chess, lastMv };
}

function renderOpeningPosition(playAudio = false) {
  const op = state.activeOpening;
  const { chess, lastMv } = buildOpeningChessAt(state.openingStep);

  let checkSquare = null;
  let matedSquare = null;
  const endBadges = [];
  const isMate = chess.isCheckmate();
  if (isMate || chess.inCheck()) {
    let wKing = null;
    let bKing = null;
    for (const row of chess.board()) {
      for (const cell of row) {
        if (cell && cell.type === "k") {
          if (cell.color === "w") wKing = cell.square;
          else bKing = cell.square;
        }
      }
    }
    const side = chess.turn();
    if (isMate) {
      matedSquare = side === "w" ? wKing : bKing;
      const winKing = side === "w" ? bKing : wKing;
      if (matedSquare) endBadges.push({ square: matedSquare, type: "loss" });
      if (winKing) endBadges.push({ square: winKing, type: "win" });
    } else {
      checkSquare = side === "w" ? wKing : bKing;
    }
  }

  state.openingBoard.setPosition({
    fen: chess.fen(),
    lastMove: lastMv ? { from: lastMv.from, to: lastMv.to } : null,
    badge: state.openingStep > 0 && lastMv ? { square: lastMv.to, type: op.steps[state.openingStep - 1].trap ? "great" : "book" } : null,
    endBadges,
    checkSquare,
    matedSquare,
  });

  if (playAudio && lastMv) sound.playForMove(lastMv);

  const badge = $("openingBadge");
  const bookMeta = getBadgeMeta("book");
  badge.className = `inline-badge ${bookMeta.cls}`;
  badge.innerHTML = bookMeta.svg;

  const coachTextEl = $("openingCoachText");

  if (state.openingMode === "study") {
    const moveHintHtml = state.openingStep > 0 && lastMv ? ` • ${formatSanHtml(lastMv.san, lastMv.color)}` : "";
    $("openingHeadline").innerHTML = `<span class="op-title-trunc">${escapeHtml(op.name)}</span><span class="op-step-meta">(${state.openingStep}/${op.steps.length}${moveHintHtml})</span>`;
    coachTextEl.textContent = state.openingStep === 0 ? op.description : op.steps[state.openingStep - 1].note;
    $("btnOpeningHint").disabled = true;
    $("btnOpPrev").disabled = state.openingStep === 0;
    $("btnOpNext").disabled = false;
  } else if (state.openingMode === "drill") {
    $("btnOpPrev").disabled = true;
    $("btnOpNext").disabled = true;
    if (state.openingStep >= op.steps.length) {
      const bestMeta = getBadgeMeta("best");
      badge.className = `inline-badge ${bestMeta.cls}`;
      badge.innerHTML = bestMeta.svg;
      $("openingHeadline").textContent = "Линия пройдена без ошибок!";
      coachTextEl.textContent = "Отличная память. Выбери другой дебют или повтори ещё раз.";
      $("btnOpeningHint").disabled = true;
    } else {
      $("openingHeadline").textContent = `Твой ход (${op.color === "w" ? "белые" : "чёрные"})`;
      coachTextEl.textContent = `Сделай верный ход по линии «${op.name}». Если ошибёшься, позиция попадёт в «Повтор ошибок».`;
      $("btnOpeningHint").disabled = false;
    }
  }
  coachTextEl.scrollTop = 0;
}

function getOpeningLegalMoves(sq) {
  if (state.openingMode === "study" || state.openingReplyPending) return [];
  const chess = state.openingMode === "srs" && state.activeSrsCard
    ? new state.Chess(state.activeSrsCard.fen)
    : buildOpeningChessAt(state.openingStep).chess;
  return chess.moves({ square: sq, verbose: true });
}

function handleOpeningMoveAttempt(from, to) {
  if (state.openingReplyPending) return false;
  if (state.openingMode === "srs" && state.activeSrsCard) {
    const card = state.activeSrsCard;
    const chess = new state.Chess(card.fen);
    const mv = chess.move({ from, to, promotion: "q" });
    if (!mv) return false;

    if (mv.san === card.expectedSan) {
      sound.playSuccess();
      srsStore.markResult(card.id, true);
      updateSrsCounter();
      state.openingBoard.setPosition({
        fen: chess.fen(),
        lastMove: { from: mv.from, to: mv.to },
        badge: { square: mv.to, type: "best" },
      });
      const okMeta = getBadgeMeta("best");
      $("openingBadge").className = `inline-badge ${okMeta.cls}`;
      $("openingBadge").innerHTML = okMeta.svg;
      $("openingHeadline").innerHTML = `Верно! (${formatSanHtml(mv.san, mv.color)})`;
      $("openingCoachText").textContent = card.note || "Карточка перенесена на следующий интервал повторения.";
      $("openingCoachText").scrollTop = 0;
    } else {
      sound.playError();
      srsStore.markResult(card.id, false);
      showOpeningHint();
      const wrongMeta = getBadgeMeta("mistake");
      $("openingBadge").className = `inline-badge ${wrongMeta.cls}`;
      $("openingBadge").innerHTML = wrongMeta.svg;
      $("openingHeadline").innerHTML = `Не совсем (${formatSanHtml(mv.san, mv.color)})`;
      $("openingCoachText").textContent = `Нужно играть ${card.expectedSan}. Посмотри на зелёную стрелку и попробуй снова.`;
      $("openingCoachText").scrollTop = 0;
    }
    return true;
  }

  if (state.openingMode !== "drill") return false;
  const op = state.activeOpening;
  if (state.openingStep >= op.steps.length) return false;

  const { chess } = buildOpeningChessAt(state.openingStep);
  const fenBefore = chess.fen();
  const expected = op.steps[state.openingStep];
  const mv = chess.move({ from, to, promotion: "q" });
  if (!mv) return false;

  if (mv.san === expected.san) {
    sound.playSuccess();
    state.openingStep++;
    renderOpeningPosition(false);

    if (state.openingStep >= op.steps.length) {
      $("openingHeadline").innerHTML = `Линия пройдена! ${formatSanHtml(mv.san, mv.color)}`;
      $("openingCoachText").textContent = expected.note;
      $("openingCoachText").scrollTop = 0;
    } else {
      $("openingHeadline").innerHTML = `Точно! ${formatSanHtml(mv.san, mv.color)}`;
      $("openingCoachText").textContent = expected.note;
      $("openingCoachText").scrollTop = 0;
    }

    if (state.openingStep < op.steps.length) {
      clearOpeningReplyLock();
      state.openingReplyPending = true;
      state.openingReplyTimer = setTimeout(() => {
        state.openingReplyPending = false;
        state.openingReplyTimer = null;
        if (state.openingMode !== "drill") return;
        state.openingStep++;
        renderOpeningPosition(true);
      }, 520);
    }
  } else {
    sound.playError();
    srsStore.addOrReset({
      openingId: op.id,
      openingName: op.name,
      stepIndex: state.openingStep,
      fen: fenBefore,
      expectedSan: expected.san,
      color: op.color,
      note: expected.note,
    });
    updateSrsCounter();
    showOpeningHint();
    const errMeta = getBadgeMeta("mistake");
    $("openingBadge").className = `inline-badge ${errMeta.cls}`;
    $("openingBadge").innerHTML = errMeta.svg;
    $("openingHeadline").innerHTML = `Ошибка: ${formatSanHtml(mv.san, mv.color)}`;
    $("openingCoachText").textContent = `В этой позиции лучше ${expected.san}. Позиция добавлена в «Повтор ошибок».`;
    $("openingCoachText").scrollTop = 0;
  }
  return true;
}

function showOpeningHint() {
  let chess, expectedSan;
  if (state.openingMode === "srs" && state.activeSrsCard) {
    chess = new state.Chess(state.activeSrsCard.fen);
    expectedSan = state.activeSrsCard.expectedSan;
  } else {
    const op = state.activeOpening;
    if (state.openingStep >= op.steps.length) return;
    chess = buildOpeningChessAt(state.openingStep).chess;
    expectedSan = op.steps[state.openingStep].san;
  }
  const legal = chess.moves({ verbose: true }).find((m) => m.san === expectedSan);
  if (legal) {
    state.openingBoard.setPosition({
      fen: chess.fen(),
      arrows: [{ from: legal.from, to: legal.to, color: "rgba(129, 182, 76, 0.9)" }],
    });
  }
}

function startNextSrsCard() {
  clearOpeningReplyLock();
  const due = srsStore.getDueCards();
  updateSrsCounter();
  $("btnOpPrev").disabled = true;

  if (!due.length) {
    state.activeSrsCard = null;
    $("openingHeadline").textContent = "Ошибок к повтору нет!";
    $("openingCoachText").textContent = "Все сложные позиции повторены. Ошибки из режима «Проверка» будут попадать сюда автоматически.";
    $("openingCoachText").scrollTop = 0;
    $("btnOpeningHint").disabled = true;
    $("btnOpNext").disabled = true;
    return;
  }
  const card = due[0];
  state.activeSrsCard = card;
  state.openingBoard.setOrientation(card.color || "w");
  state.openingBoard.setPosition({ fen: card.fen });
  $("btnOpeningHint").disabled = false;
  $("btnOpNext").disabled = false;
  $("openingHeadline").textContent = `Повтор: ${card.openingName}`;
  $("openingCoachText").textContent = "Вспомни правильный ход в этой позиции.";
  $("openingCoachText").scrollTop = 0;
}

function updateSrsCounter() {
  $("srsDueCount").textContent = String(srsStore.getDueCards().length);
}

/* ==========================================================================
   Settings, Module Diagnostics & JSON Backup
   ========================================================================== */

function bindSettingsControls() {
  $("setChessUsername").value = state.settings.chessUsername;
  $("setTheme").value = state.settings.theme;
  $("setPieceSet").value = state.settings.pieceSet;
  $("setSoundEnabled").checked = state.settings.soundEnabled;
  $("setEngineDepth").value = String(state.settings.engineDepth);
  // Preserve full compatibility with existing localStorage geminiKeys (single or multiline)
  const storedKeysDisplay = String(state.settings.geminiKeys || "")
    .split(/[\r\n,]+/)
    .map((k) => k.trim())
    .filter(Boolean)
    .join(", ");
  $("setGeminiKeys").value = storedKeysDisplay;
  $("setGeminiBaseUrl").value = state.settings.geminiBaseUrl;

  const toggleKeyBtn = $("btnToggleApiKey");
  if (toggleKeyBtn) {
    toggleKeyBtn.addEventListener("click", () => {
      const input = $("setGeminiKeys");
      const showPlain = input.type === "password";
      input.type = showPlain ? "text" : "password";
      $("iconEyeShow").hidden = showPlain;
      $("iconEyeHide").hidden = !showPlain;
      toggleKeyBtn.title = showPlain ? "Скрыть ключ" : "Показать ключ";
    });
  }

  $("btnSaveProfile").addEventListener("click", async () => {
    const newNick = $("setChessUsername").value.trim();
    state.settings.chessUsername = newNick;
    saveSettings();
    $("chessComGamesList").innerHTML = "";
    if (!newNick) {
      showToast("Профиль сохранён");
      return;
    }
    showToast("Профиль сохранён — проверяю последнюю партию...");
    switchTab("review");
    setReviewSubscreen("board");
    await initReviewStartup();
  });

  $("setTheme").addEventListener("change", (e) => {
    state.settings.theme = e.target.value;
    applyTheme(state.settings.theme);
    saveSettings();
  });

  $("setPieceSet").addEventListener("change", (e) => {
    state.settings.pieceSet = e.target.value;
    state.reviewBoard.setPieceSet(state.settings.pieceSet);
    state.openingBoard.setPieceSet(state.settings.pieceSet);
    saveSettings();
  });

  $("setSoundEnabled").addEventListener("change", (e) => {
    state.settings.soundEnabled = e.target.checked;
    sound.setEnabled(state.settings.soundEnabled);
    saveSettings();
  });

  $("btnTestSound").addEventListener("click", () => {
    sound.playMove();
    setTimeout(() => sound.playCapture(), 180);
    setTimeout(() => sound.playCheck(), 380);
  });

  $("setEngineDepth").addEventListener("change", (e) => {
    state.settings.engineDepth = Number(e.target.value);
    saveSettings();
  });

  $("btnSaveAi").addEventListener("click", () => {
    const cleanedKeys = $("setGeminiKeys").value
      .split(/[\r\n,]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    state.settings.geminiKeys = cleanedKeys.join("\n");
    state.settings.geminiBaseUrl = $("setGeminiBaseUrl").value.trim().replace(/\/+$/, "");
    $("setGeminiKeys").value = cleanedKeys.join(", ");
    $("setGeminiBaseUrl").value = state.settings.geminiBaseUrl;
    clearCoachModelCache();
    saveSettings();
    showToast("Настройки ИИ сохранены");
  });

  $("btnExportJson").addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      settings: { ...state.settings, geminiKeys: "" },
      srsCards: srsStore.exportData(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "chesslab-backup.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $("inputImportJson").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.srsCards) srsStore.importData(data.srsCards);
      if (data.settings) {
        state.settings = { ...state.settings, ...data.settings, geminiKeys: state.settings.geminiKeys };
        saveSettings();
        applyTheme(state.settings.theme);
      }
      updateSrsCounter();
      showToast("Прогресс импортирован!");
    } catch {
      showToast("Неверный формат .json");
    }
    e.target.value = "";
  });

  $("btnClearAppCache").addEventListener("click", async () => {
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      clearCoachModelCache();
      showToast("Кэш очищен, перезагружаю...");
      setTimeout(() => window.location.reload(), 350);
    } catch {
      window.location.reload();
    }
  });
}

async function refreshModuleStatus() {
  const list = $("moduleStatusList");
  const mode = await engine.init();
  let hasLocalPiece = false;
  try {
    const r = await fetch("./pieces/wK.svg", { method: "HEAD" });
    hasLocalPiece = r.ok;
  } catch {}

  const items = [
    ["Версия приложения", APP_VERSION],
    ["Stockfish (lib/)", mode === "local-worker" ? "✅ Локальный Web Worker" : "⚠️ Не найден (демо-режим)"],
    ["Фигуры (pieces/)", hasLocalPiece ? "✅ 12 локальных SVG" : "ℹ️ Авто-fallback (Fresca SVG)"],
    ["Позиций в повторе ошибок", `${srsStore.cards.length} (к повтору: ${srsStore.getDueCards().length})`],
  ];

  list.innerHTML = items
    .map(([k, v]) => `<div class="status-item"><span>${k}</span><strong>${v}</strong></div>`)
    .join("");
}

/* ==========================================================================
   Keyboard Shortcuts (PC)
   ========================================================================== */

function bindKeyboardShortcuts() {
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.openMoreMenuId) {
        e.preventDefault();
        closeAllMoreMenus();
        return;
      }
      if (isImportModalOpen()) {
        e.preventDefault();
        closeImportModal();
        return;
      }
      if (!["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
        if (handleBackNavigation({ fromPopState: false })) {
          e.preventDefault();
        }
      }
      return;
    }

    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (isImportModalOpen()) return;
    if (state.activeTab !== "review") return;
    if (e.key === "ArrowRight") goToPly(state.currentPly + 1, true);
    else if (e.key === "ArrowLeft") goToPly(state.currentPly - 1, true);
    else if (e.key === "Home") goToPly(0, false);
    else if (e.key === "End") goToPly(state.positions.length - 1, false);
    else if (e.key.toLowerCase() === "f") {
      state.reviewBoard.flip();
      syncEvalBarOrientation();
    }
  });
}

bootstrap();
