# Скрипт скачивает локальные файлы для 100% офлайн-работы на GitHub Pages:
# 1) 12 SVG-фигур (по умолчанию 'fresca' — минималистичный Neo-стиль; можно поменять на 'maestro', 'alpha', 'merida')
# 2) Деревянные звуки фигур (Lichess standard .mp3) в папку sounds/
# 3) chess.mjs (логика шахмат)
# 4) Облегчённый однопоточный Stockfish 16.1 Lite Single (~6–7 МБ, без COOP/COEP)

param(
  [string]$PieceSet = "fresca"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path ".\pieces", ".\sounds", ".\lib" | Out-Null

$pieces = @("wP","wN","wB","wR","wQ","wK","bP","bN","bB","bR","bQ","bK")
Write-Host "Скачиваю 12 SVG-фигур ($PieceSet)..." -ForegroundColor Green
foreach ($p in $pieces) {
  $url = "https://raw.githubusercontent.com/lichess-org/lila/master/public/piece/$PieceSet/$p.svg"
  Invoke-WebRequest -Uri $url -OutFile ".\pieces\$p.svg"
}

$sounds = @("Move.mp3","Capture.mp3","GenericNotify.mp3","Confirmation.mp3","Error.mp3")
Write-Host "Скачиваю деревянные звуки фигур (Lichess standard)..." -ForegroundColor Green
foreach ($s in $sounds) {
  $url = "https://raw.githubusercontent.com/lichess-org/lila/master/public/sound/standard/$s"
  Invoke-WebRequest -Uri $url -OutFile ".\sounds\$s"
}

Write-Host "Скачиваю chess.mjs..." -ForegroundColor Green
Invoke-WebRequest -Uri "https://cdn.jsdelivr.net/npm/chess.js@1.0.0-beta.8/dist/esm/chess.js" -OutFile ".\lib\chess.mjs"

Write-Host "Скачиваю однопоточный Stockfish 16.1 Lite Single (~7 МБ)..." -ForegroundColor Green
$sfBase = "https://cdn.jsdelivr.net/npm/stockfish@16.1.0/src"
Invoke-WebRequest -Uri "$sfBase/stockfish-16.1-lite-single.js" -OutFile ".\lib\stockfish-16.1-lite-single.js"
Invoke-WebRequest -Uri "$sfBase/stockfish-16.1-lite-single.wasm" -OutFile ".\lib\stockfish-16.1-lite-single.wasm"

Write-Host "Готово! Можно заливать репозиторий на GitHub Pages." -ForegroundColor Cyan
