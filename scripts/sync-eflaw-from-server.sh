#!/usr/bin/env bash
# 서버가 받은 법령 시행본(eflaw)을 노트북으로 가져온다 — 노트북 IP는 법제처에 등록돼 있지 않아 노트북이 직접 못 받을 때(2026-10-06).
# 서버에만 있는 파일(새 법령 · 매일 갱신으로 늘어난 시행본)만 tar로 묶어 받고, manifest.json · checked.json을 서버 것으로 바꾼다.
# 서버 manifest는 노트북 것의 상위집합이어야 한다(같은 사본에서 출발해 서버만 갱신된 경우). 노트북에서 따로 받은 법령이 있으면 쓰지 말 것.
# 사용(Git Bash): bash scripts/sync-eflaw-from-server.sh   → 끝나면 npm run index:rulings 로 색인을 다시 만든다.
set -euo pipefail

HOST="${SEBEOP_HOST:-root@203.0.113.10}"
KEY="${SEBEOP_KEY:-$HOME/.ssh/sebeop_server}"
LOCAL="${LAW_DATA_DIR:-C:/sebeop-data}/eflaw"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")
TMP="$(mktemp -d)"

"${SSH[@]}" 'cd /srv/sebeop-data/eflaw && find . -type f -name "*.json.gz" -printf "%P\n"' | sort > "$TMP/server.txt"
(cd "$LOCAL" && find . -type f -name "*.json.gz" -printf "%P\n") | sort > "$TMP/local.txt"
comm -23 "$TMP/server.txt" "$TMP/local.txt" > "$TMP/missing.txt"
echo "서버 $(wc -l < "$TMP/server.txt")개 · 노트북 $(wc -l < "$TMP/local.txt")개 · 받을 것 $(wc -l < "$TMP/missing.txt")개"
if [ -s "$TMP/missing.txt" ]; then
  "${SSH[@]}" "cd /srv/sebeop-data/eflaw && tar -cf - -T -" < "$TMP/missing.txt" | tar -xf - -C "$LOCAL"
fi
scp -q -i "$KEY" "$HOST:/srv/sebeop-data/eflaw/manifest.json" "$LOCAL/manifest.json"
scp -q -i "$KEY" "$HOST:/srv/sebeop-data/eflaw/checked.json" "$LOCAL/checked.json" || true
echo "완료: 노트북 $(find "$LOCAL" -type f -name '*.json.gz' | wc -l)개 시행본. 다음: npm run index:rulings"
rm -rf "$TMP"
