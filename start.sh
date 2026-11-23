#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-3000}"
URL="http://localhost:$PORT"

if [ ! -d node_modules ]; then
  echo "Instalando dependencias…"
  npm install
fi

if ! curl -fsS "$URL" >/dev/null 2>&1; then
  echo "Arrancando servidor en $URL …"
  nohup node server.js > ratings-video-engine.log 2>&1 &
  for _ in $(seq 1 30); do
    if curl -fsS "$URL" >/dev/null 2>&1; then break; fi
    sleep 1
  done
else
  echo "Servidor ya activo en $URL"
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
elif command -v open >/dev/null 2>&1; then
  open "$URL"
fi

echo "Listo → $URL"
