#!/bin/sh
# 開発サーバーを立てて、画面を操作するテストをすべて実行する
set -eu
pnpm run dev --port 5199 --strictPort --host 127.0.0.1 &
server=$!
trap 'kill $server' EXIT
for _ in $(seq 60); do
  curl -sf http://127.0.0.1:5199/ > /dev/null && break
  sleep 1
done
LANES="${LANES:-2}" node tests/walk.mjs "$@"
