let cachedChessCtor = null;

export async function loadChessJs() {
  if (cachedChessCtor) return cachedChessCtor;

  try {
    const mod = await import("./chess.mjs");
    cachedChessCtor = mod.Chess;
    return cachedChessCtor;
  } catch {
    const mod = await import("https://esm.sh/chess.js@1.0.0-beta.8");
    cachedChessCtor = mod.Chess;
    return cachedChessCtor;
  }
}
