/**
 * coach.js — Strictly Hybrid AI Coach
 * Gemini NEVER invents moves or evaluates positions on its own.
 * It receives exact Stockfish facts (FEN, played move, best move, eval, SAN PV lines)
 * and translates them into 2-3 clear Russian sentences.
 * Standard reliable generateContent request: basic generationConfig, 30s AbortController timeout, exact error reporting.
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
        // Non-JSON body (e.g. proxy HTML/text)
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
    // Propagate real network/timeout errors directly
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
    // Some custom proxies only forward :generateContent and return 404/405 on /models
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

        // 503 Service Unavailable -> switch immediately to next model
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
        const text = parts
          .filter((p) => !p.thought && p.text)
          .map((p) => p.text)
          .join("\n")
          .trim();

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
