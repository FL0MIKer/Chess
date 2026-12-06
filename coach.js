/**
 * coach.js — Strictly Hybrid AI Coach
 * Gemini NEVER invents moves or evaluates positions on its own.
 * It receives exact Stockfish facts (FEN, played move, best move, eval, SAN PV lines)
 * and translates them into 2-3 clear Russian sentences.
 * Fast responses: thinkingBudget: 0 (with 400 fallback), maxOutputTokens: 350, 12s timeout, fast fail on network errors.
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
const REQUEST_TIMEOUT_MS = 12000;
const DISCOVERY_TIMEOUT_MS = 5000;

// Cache discovered available models per (baseUrl + apiKey)
const modelListCache = new Map();

export function clearCoachModelCache() {
  modelListCache.clear();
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

/**
 * Instant deterministic Russian comment from Stockfish math (works 100% offline)
 */
export function buildOfflineCoachComment(moveData) {
  if (!moveData || !moveData.classification) {
    if (moveData && moveData.ply > 0 && moveData.san) {
      const numPrefix = moveData.moveNumber
        ? (moveData.color === "b" ? `${moveData.moveNumber}...` : `${moveData.moveNumber}. `)
        : "";
      const sanHtml = formatSanHtml(moveData.san, moveData.color);
      return {
        headline: `Ход ${numPrefix}${moveData.san}`,
        headlineHtml: `Ход ${escapeHtml(numPrefix)}${sanHtml}`,
        text: "Анализ ещё не запущен. Открой «Отчёт» и нажми «Анализ», чтобы увидеть оценку и разбор ошибок.",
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

  switch (moveData.classification) {
    case "brilliant":
      return {
        headline: `${label} (${moveData.san}!!)`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml}!!)`,
        text: `Блестящая жертва ${moveData.san}! Материал отдан ради решающей атаки или тактического перевеса (${evText}).`,
      };
    case "great":
      return {
        headline: `${label} (${moveData.san}!)`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml}!)`,
        text: `Единственный сильный ход ${moveData.san} в критический момент — остальные продолжения заметно хуже (${evText}).`,
      };
    case "miss":
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: `Упущен сильный шанс (оценка откатилась к ${evText}).${bestHint ? ` Выигрывало или давало большой перевес ${bestHint}.` : ""}`,
      };
    case "book":
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: `Ход ${moveData.san} — известное дебютное продолжение. Позиция остаётся в рамках теории (${evText}).`,
      };
    case "best":
    case "excellent":
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: `${moveData.san} — точный ход, который удерживает или усиливает позицию (${evText}).`,
      };
    case "good":
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: `Надёжный ход ${moveData.san}.${bestHint ? ` Чуть точнее было ${bestHint}.` : ""}`,
      };
    case "inaccuracy":
      return {
        headline: `${label} (${moveData.san}?!)`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml}?!)`,
        text: `Позиция немного просела (${evText}).${bestHint ? ` Сильнее выглядело ${bestHint}.` : ""}`,
      };
    case "mistake":
      return {
        headline: `${label} (${moveData.san}?)`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml}?)`,
        text: `Ход ${moveData.san} отдаёт инициативу или материал (${evText}).${bestHint ? ` Лучший ответ движка: ${bestHint}.` : ""}`,
      };
    case "blunder":
      return {
        headline: `${label} (${moveData.san}??)`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml}??)`,
        text: `Критическая ошибка — оценка резко изменилась до ${evText}.${bestHint ? ` Нужно было играть ${bestHint}.` : ""} Нажми «Вариант», чтобы увидеть наказание.`,
      };
    default:
      return {
        headline: `${label} (${moveData.san})`,
        headlineHtml: `${escapeHtml(label)} (${sanHtml})`,
        text: `Ход ${moveData.san} (оценка ${evText}).`,
      };
  }
}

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

function shortenError(msg, maxLen = 140) {
  const clean = String(msg || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? clean.slice(0, maxLen - 1).trimEnd() + "…" : clean;
}

async function extractApiError(res, model) {
  let serverMsg = "";
  try {
    const data = await res.json();
    serverMsg = data?.error?.message || "";
  } catch {
    // Response was not JSON
  }
  if (serverMsg) {
    return { raw: serverMsg, short: shortenError(serverMsg, 140) };
  }
  const fallback = `HTTP ${res.status} (${model})`;
  return { raw: fallback, short: shortenError(fallback, 140) };
}

function supportsThinkingConfig(model) {
  return /gemini-(?:2\.5|3\.|4)/i.test(model);
}

/**
 * Fetch wrapper with strict timeout and external AbortSignal support.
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
      const timeoutErr = new Error("Сервер ИИ не отвечает (проверь VPN или Base URL)");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    if (err?.name === "AbortError") {
      throw err;
    }
    const netErr = new Error("Нет связи с Gemini API (проверь VPN или Base URL)");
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
 * Query GET {baseUrl}/v1beta/models?key={apiKey} once per (baseUrl, key).
 * Fails fast on network/timeout/401/403 so we don't hang across 3 models.
 */
async function resolveModelsForKey(baseUrl, apiKey, signal) {
  const cacheKey = `${baseUrl}|${apiKey}`;
  if (modelListCache.has(cacheKey)) {
    return modelListCache.get(cacheKey);
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/v1beta/models?key=${encodeURIComponent(apiKey)}`,
    { method: "GET" },
    signal,
    DISCOVERY_TIMEOUT_MS
  );

  if (res.status === 401 || res.status === 403) {
    const errInfo = await extractApiError(res, "models");
    const authErr = new Error(errInfo.short);
    authErr.isAuthOrRegion = true;
    throw authErr;
  }

  if (!res.ok) {
    return FALLBACK_MODELS;
  }

  const data = await res.json();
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
    // Prefer newest version first (reverse lexicographical puts 3.x / 2.5 before 2.0 / 1.5)
    autoFlash.sort().reverse();
    const top = autoFlash.slice(0, 3);
    modelListCache.set(cacheKey, top);
    return top;
  }

  return FALLBACK_MODELS;
}

async function callGenerateContent({ baseUrl, apiKey, model, prompt, useThinkingBudget, signal }) {
  const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const generationConfig = {
    temperature: 0.35,
    maxOutputTokens: 350,
  };
  if (useThinkingBudget) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  return await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig,
      }),
    },
    signal,
    REQUEST_TIMEOUT_MS
  );
}

/**
 * Request a live 2-3 sentence Russian explanation from Gemini using strictly Stockfish facts (in SAN).
 */
export async function askGeminiCoach(moveData, settings, { signal = null } = {}) {
  const keys = String(settings.geminiKeys || "")
    .split(/\r?\n/)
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
    "Ты шахматный тренер. Объясни ОДИН ход игрока живо и понятно на русском языке (строго 2–3 коротких предложения, без воды и без выдуманных ходов).",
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
      // Network/timeout error means host is unreachable -> abort immediately instead of hanging on more keys
      if (err?.isTimeout || err?.isNetwork) throw err;
      lastError = err;
      continue;
    }

    for (const model of models) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      try {
        let useThinking = supportsThinkingConfig(model);
        let res = await callGenerateContent({ baseUrl, apiKey, model, prompt, useThinkingBudget: useThinking, signal });

        // If a model rejects thinkingConfig with HTTP 400, retry once without thinkingConfig
        if (res.status === 400 && useThinking) {
          const errInfo = await extractApiError(res, model);
          if (/thinking/i.test(errInfo.raw)) {
            res = await callGenerateContent({ baseUrl, apiKey, model, prompt, useThinkingBudget: false, signal });
          } else {
            lastError = new Error(errInfo.short);
            continue;
          }
        }

        if (res.status === 503) {
          const errInfo = await extractApiError(res, model);
          lastError = new Error(errInfo.short);
          continue;
        }

        if (res.status === 429) {
          const errInfo = await extractApiError(res, model);
          lastError = new Error(errInfo.short);
          await sleep(700, signal);
          continue;
        }

        if (!res.ok) {
          const errInfo = await extractApiError(res, model);
          lastError = new Error(errInfo.short);
          if (res.status === 401 || res.status === 403) {
            break;
          }
          continue;
        }

        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts
          .filter((p) => !p.thought && p.text)
          .map((p) => p.text)
          .join("\n")
          .trim();

        if (text) {
          return { text, model };
        }

        const blockReason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
        if (blockReason) {
          lastError = new Error(shortenError(`Пустой ответ (${blockReason})`, 140));
        }
      } catch (err) {
        if (err?.name === "AbortError" && !err?.isTimeout) {
          throw err;
        }
        // Fail fast on network/timeout instead of hanging 12s × remaining models
        if (err?.isTimeout || err?.isNetwork) {
          throw err;
        }
        lastError = new Error(shortenError(err?.message || "Ошибка сети при запросе к Gemini", 140));
      }
    }
  }

  throw lastError || new Error("Не удалось получить ответ от Gemini API.");
}
