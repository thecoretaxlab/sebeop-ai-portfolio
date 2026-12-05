#!/usr/bin/env bash
# 서버가 받은 행정규칙(admrul)을 노트북으로 가져온다 — 노트북 IP는 법제처에 등록돼 있지 않아 노트북이 직접 못 받을 때(2026-10-10, 조정대상지역 · 투기과열지구 공고).
# 서버에만 있는 본문 파일만 tar로 묶어 받고, index.jsonl · done.txt · excluded.txt · list-complete.txt를 서버 것으로 바꾼다.
# 서버 목록은 노트북 것의 상위집합이어야 한다(같은 사본에서 출발해 서버만 갱신된 경우).
# 사용(Git Bash): bash scripts/sync-admrul-from-server.sh   → 서버(npm run web)는 다음 시작 때 새 목록을 읽는다.
set -euo pipefail

HOST="${SEBEOP_HOST:-root@203.0.113.10}"
KEY="${SEBEOP_KEY:-$HOME/.ssh/sebeop_server}"
LOCAL="${LAW_DATA_DIR:-C:/sebeop-data}/admrul"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")
TMP="$(mktemp -d)"

"${SSH[@]}" 'cd /srv/sebeop-data/admrul/body && find . -type f -printf "%P\n"' | sort > "$TMP/server.txt"
(cd "$LOCAL/body" && find . -type f -printf "%P\n") | sort > "$TMP/local.txt"
comm -23 "$TMP/server.txt" "$TMP/local.txt" > "$TMP/missing.txt"
echo "본문: 서버 $(wc -l < "$TMP/server.txt")개 · 노트북 $(wc -l < "$TMP/local.txt")개 · 받을 것 $(wc -l < "$TMP/missing.txt")개"
if [ -s "$TMP/missing.txt" ]; then
  "${SSH[@]}" "cd /srv/sebeop-data/admrul/body && tar -cf - -T -" < "$TMP/missing.txt" | tar -xf - -C "$LOCAL/body"
fi
for f in index.jsonl done.txt excluded.txt list-complete.txt; do
  scp -q -i "$KEY" "$HOST:/srv/sebeop-data/admrul/$f" "$LOCAL/$f" || true
done
echo "완료: 노트북 목록 $(wc -l < "$LOCAL/index.jsonl")건 · 본문 $(find "$LOCAL/body" -type f | wc -l)개."
rm -rf "$TMP"
