#!/usr/bin/env bash
# scripts/worktree-setup.ps1 의 Git Bash 판(같은 동작: .env 복사 · node_modules 연결 · 고유 PORT). 사용: bash scripts/worktree-setup.sh [--install] [--port N]
set -euo pipefail
INSTALL=0; PORT=0
while [ $# -gt 0 ]; do case "$1" in --install) INSTALL=1;; --port) PORT="$2"; shift;; esac; shift; done
HERE="$(pwd -W 2>/dev/null || pwd)"
MAIN="$(git worktree list --porcelain | head -1 | sed 's/^worktree //')"
[ -f .env ] || { [ -f "$MAIN/.env" ] && cp "$MAIN/.env" .env && echo ".env 복사: $MAIN/.env" || echo "주의: 주 저장소에 .env가 없습니다"; }
if [ ! -e node_modules ]; then
  if [ "$INSTALL" = 1 ] || [ ! -d "$MAIN/node_modules" ]; then npm ci --no-audit --no-fund && echo "node_modules: npm ci"
  else cmd //c mklink //J node_modules "$(cygpath -w "$MAIN/node_modules")" >/dev/null && echo "node_modules: 주 저장소에 연결(junction)"; fi
fi
if [ "$PORT" = 0 ]; then
  NAME="$(basename "$HERE")"; H=0
  for ((i=0;i<${#NAME};i++)); do H=$(( (H*31 + $(printf '%d' "'${NAME:$i:1}")) % 900 )); done
  PORT=$((8100 + H))
fi
free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
n=0; while ! free "$PORT" && [ $n -lt 50 ]; do PORT=$((8100 + ((PORT-8100+1) % 900))); n=$((n+1)); done
if grep -q '^PORT=' .env 2>/dev/null; then sed -i "s/^PORT=.*/PORT=$PORT/" .env; else printf 'PORT=%s\n' "$PORT" >> .env; fi
echo "PORT=$PORT (.env에 기록) → npm run web -- --no-update → http://localhost:$PORT"
