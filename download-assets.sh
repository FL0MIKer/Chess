#!/usr/bin/env bash
set -e

PIECE_SET="${1:-fresca}"
mkdir -p pieces sounds lib

echo "Скачиваю 12 SVG-фигур ($PIECE_SET)..."
for p in wP wN wB wR wQ wK bP bN bB bR bQ bK; do
  curl -fsSL "https://raw.githubusercontent.com/lichess-org/lila/master/public/piece/${PIECE_SET}/${p}.svg" -o "pieces/${p}.svg"
done

echo "Скачиваю деревянные звуки фигур (Lichess standard)..."
for s in Move.mp3 Capture.mp3 GenericNotify.mp3 Confirmation.mp3 Error.mp3; do
  curl -fsSL "https://raw.githubusercontent.com/lichess-org/lila/master/public/sound/standard/${s}" -o "sounds/${s}"
done

echo "Скачиваю chess.mjs..."
curl -fsSL "https://cdn.jsdelivr.net/npm/chess.js@1.0.0-beta.8/dist/esm/chess.js" -o "lib/chess.mjs"

echo "Скачиваю однопоточный Stockfish 16.1 Lite Single (~7 МБ, без COOP/COEP)..."
SF_BASE="https://cdn.jsdelivr.net/npm/stockfish@16.1.0/src"
curl -fsSL "${SF_BASE}/stockfish-16.1-lite-single.js" -o "lib/stockfish-16.1-lite-single.js"
curl -fsSL "${SF_BASE}/stockfish-16.1-lite-single.wasm" -o "lib/stockfish-16.1-lite-single.wasm"

echo "Готово! Залей файлы на GitHub и включи GitHub Pages."
