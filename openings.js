/**
 * openings.js — Openings & Traps Trainer with Study Mode, Drill Mode, and SM-2 SRS Deck
 */

export const STARTER_OPENINGS = [
  {
    id: "italian-fried-liver",
    name: "Итальянская: атака на f7",
    color: "w",
    category: "Ловушка",
    description: "Классическая атака «Жареная печень» против защиты двух коней.",
    steps: [
      { san: "e4", note: "Захватываем центр и открываем диагонали ферзю и слону." },
      { san: "e5", note: "Чёрные симметрично отвечают в центре." },
      { san: "Nf3", note: "Развиваем коня с темпом и атакуем пешку e5." },
      { san: "Nc6", note: "Чёрные защищают пешку e5 конём." },
      { san: "Bc4", note: "Слон нацеливается на самое слабое поле соперника — f7." },
      { san: "Nf6", note: "Защита двух коней — чёрные контратакуют e4." },
      { san: "Ng5", note: "Острый наскок! Вместе со слоном давим на f7.", trap: true },
      { san: "d5", note: "Единственная здравая защита, перекрывающая слона." },
      { san: "exd5", note: "Вскрываем линию e. Если чёрные возьмут Nxd5?? — последует жертва Nxf7!" },
    ],
  },
  {
    id: "legal-trap",
    name: "Мат Легаля (ловушка)",
    color: "w",
    category: "Ловушка",
    description: "Жертва ферзя за красивый мат лёгкими фигурами.",
    steps: [
      { san: "e4", note: "Борьба за центр." },
      { san: "e5", note: "Ответ чёрных." },
      { san: "Nf3", note: "Развитие с атакой на e5." },
      { san: "d6", note: "Защита Филидора — немного пассивное начало." },
      { san: "Bc4", note: "Слон прицеливается к пункту f7." },
      { san: "Bg4", note: "Чёрные связывают коня f3 с ферзём — это и есть приманка." },
      { san: "Nc3", note: "Спокойно развиваем второго коня." },
      { san: "g6", note: "Неточность! Если чёрные не защитили коня d7 или поле e5, срабатывает тактика." },
      { san: "Nxe5", note: "Жертва ферзя! Если Bxd1??, то Bxf7+ Ke7 Nd5# — мат!", trap: true },
    ],
  },
  {
    id: "stafford-gambit",
    name: "Гамбит Стаффорда",
    color: "b",
    category: "Ловушка",
    description: "Острая ловушка за чёрных в Русской партии для быстрых контролей.",
    steps: [
      { san: "e4", note: "Белые начинают с e4." },
      { san: "e5", note: "Симметричный ответ." },
      { san: "Nf3", note: "Атака на e5." },
      { san: "Nf6", note: "Русская партия (защита Петрова)." },
      { san: "Nxe5", note: "Белые забирают центральную пешку." },
      { san: "Nc6", note: "Гамбит Стаффорда: отдаём пешку ради бешеного темпа развития.", trap: true },
      { san: "Nxc6", note: "Белые меняются, надеясь остаться с лишней пешкой." },
      { san: "dxc6", note: "Вскрываем сразу и слона c8, и ферзя d8!" },
      { san: "d3", note: "Белые укрепляют e4." },
      { san: "Bc5", note: "Нацеливаемся на f2 и готовим Ng4. У чёрных опаснейшая атака." },
    ],
  },
  {
    id: "sicilian-alapin",
    name: "Сицилианская: вариант Алапина",
    color: "w",
    category: "Дебют",
    description: "Спокойная, надёжная схема против 1...c5 без зубрежки 20 ходов теории.",
    steps: [
      { san: "e4", note: "Захватываем центр." },
      { san: "c5", note: "Чёрные играют Сицилианскую защиту." },
      { san: "c3", note: "Ход Алапина: готовим мощный пешечный центр через d4." },
      { san: "Nf6", note: "Чёрные сразу контратакуют пешку e4." },
      { san: "e5", note: "Прогоняем коня с темпом и захватываем пространство." },
      { san: "Nd5", note: "Конь прыгает в центр." },
      { san: "d4", note: "Строим крепкий центр и открываем фигуры." },
    ],
  },
  {
    id: "caro-kann-core",
    name: "Защита Каро-Канн (база)",
    color: "b",
    category: "Дебют",
    description: "Прочный дебют за чёрных с понятным планом против 1.e4.",
    steps: [
      { san: "e4", note: "Белые захватывают центр." },
      { san: "c6", note: "Готовим подрыв d5 при поддержке пешки c6." },
      { san: "d4", note: "Белые строят идеальный центр." },
      { san: "d5", note: "Сразу атакуем пешку e4." },
      { san: "Nc3", note: "Белые защищают e4 конём." },
      { san: "dxe4", note: "Размениваемся в центре." },
      { san: "Nxe4", note: "Конь выходит в центр." },
      { san: "Bf5", note: "Главный плюс Каро-Канна: белопольный слон выходит ДО хода e6!" },
    ],
  },
];

const SRS_STORAGE_KEY = "chesslab_srs_v1";

export class SrsStore {
  constructor() {
    this.cards = this._load();
  }

  _load() {
    try {
      return JSON.parse(localStorage.getItem(SRS_STORAGE_KEY) || "[]");
    } catch {
      return [];
    }
  }

  save() {
    localStorage.setItem(SRS_STORAGE_KEY, JSON.stringify(this.cards));
  }

  exportData() {
    return this.cards;
  }

  importData(cards) {
    if (Array.isArray(cards)) {
      this.cards = cards;
      this.save();
    }
  }

  addOrReset({ openingId, openingName, stepIndex, fen, expectedSan, color, note }) {
    const id = `${openingId}:${stepIndex}`;
    const existing = this.cards.find((c) => c.id === id);
    const now = Date.now();
    if (existing) {
      existing.intervalDays = 0;
      existing.ease = Math.max(1.3, existing.ease - 0.2);
      existing.dueAt = now;
      existing.mistakes = (existing.mistakes || 0) + 1;
    } else {
      this.cards.push({
        id,
        openingId,
        openingName,
        stepIndex,
        fen,
        expectedSan,
        color,
        note,
        intervalDays: 0,
        ease: 2.5,
        dueAt: now,
        mistakes: 1,
      });
    }
    this.save();
  }

  markResult(cardId, passed) {
    const card = this.cards.find((c) => c.id === cardId);
    if (!card) return;
    if (passed) {
      card.intervalDays = card.intervalDays === 0 ? 1 : Math.round(card.intervalDays * card.ease);
      card.ease = Math.min(2.8, card.ease + 0.1);
      card.dueAt = Date.now() + card.intervalDays * 86400_000;
    } else {
      card.intervalDays = 0;
      card.dueAt = Date.now();
      card.mistakes = (card.mistakes || 0) + 1;
    }
    this.save();
  }

  getDueCards() {
    const now = Date.now();
    return this.cards.filter((c) => c.dueAt <= now);
  }
}

export const srsStore = new SrsStore();
