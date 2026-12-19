#!/bin/zsh
# 더블클릭하면 편집기 서버를 켜고 브라우저를 연다.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=${EDITOR_PORT:-4870}
if ! curl -s "http://localhost:$PORT/api/info" >/dev/null; then
  node server.mjs --port $PORT &
  sleep 1
fi
open "http://localhost:$PORT"
wait
