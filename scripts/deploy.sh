#!/usr/bin/env bash
# 서버에 코드 올리기(Git Bash에서 실행). main 브랜치에 커밋된 내용만 간다 — 자료(DATA_DIR)와 .env는 건드리지 않는다.
# 사용: bash scripts/deploy.sh
# 서버: /srv/sebeop(코드) · /srv/sebeop-data(자료) · systemd 서비스 sebeop · Caddy(https). 자세한 것은 docs/서버.md
set -euo pipefail

HOST="${SEBEOP_HOST:-root@203.0.113.10}"
KEY="${SEBEOP_KEY:-$HOME/.ssh/sebeop_server}"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")

cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain)" ]; then
  echo "커밋하지 않은 변경이 있어 배포하지 않습니다. 공통 인계와 변경 사항을 먼저 정리하세요." >&2
  exit 1
fi
MAIN="$(git rev-parse main)"
REMOTE_MAIN="$(git ls-remote origin refs/heads/main | cut -f1)"
if [ "$(git rev-parse HEAD)" != "$MAIN" ] || [ "$REMOTE_MAIN" != "$MAIN" ]; then
  echo "현재 커밋·로컬 main·원격 main이 달라 배포하지 않습니다. 최신 변경을 합치고 검사한 뒤 다시 실행하세요." >&2
  exit 1
fi
REV="$MAIN"
BEFORE="$("${SSH[@]}" 'cat /srv/sebeop/REVISION')"
if [[ ! "$BEFORE" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "서버의 현재 코드 판을 확인하지 못해 배포하지 않습니다." >&2
  exit 1
fi
node --env-file-if-exists=.env scripts/release-check.ts --base "$BEFORE"
if [ -n "$(git status --porcelain)" ] || [ "$(git rev-parse HEAD)" != "$MAIN" ] || [ "$(git rev-parse main)" != "$MAIN" ] || [ "$(git ls-remote origin refs/heads/main | cut -f1)" != "$MAIN" ]; then
  echo "검사 중 코드가 바뀌어 배포하지 않습니다. 최신 변경을 확인하세요." >&2
  exit 1
fi
echo "올리는 판: $REV"

# 올리는 판의 추적 파일 목록을 함께 보낸다(scratch/는 gitignore). 서버는 이전 배포 목록에 있었지만 이번 판에 없는
# 파일만 지워, git에서 지운 화면 자산 등이 서버에 남아 서비스되지 않게 한다. 목록이 없던 첫 배포는 아무것도 지우지 않는다.
MANIFEST="scratch/release/DEPLOY_FILES"
mkdir -p "$(dirname "$MANIFEST")"
git ls-tree -r --name-only "$MAIN" > "$MANIFEST"

# 같은 서버의 동시 배포는 운영체제 파일 잠금으로 거절한다. 잠금을 받은 뒤 판을 다시 확인한다.
# 압축 해제부터 재시작까지 같은 SSH 프로세스가 잠금을 유지한다. .env · DATA_DIR는 건드리지 않는다.
# REVISION은 서버가 시작할 때 읽어 응답의 meta.revision이 되므로 재시작 전에 새 판을 쓴다. 대신 npm ci · 재시작 ·
# 반영 후 검사 중 하나라도 실패하면 이전 판으로 되돌려, REVISION은 늘 '마지막으로 검사를 통과한 판'을 가리킨다.
read -r -d '' REMOTE_SCRIPT <<'REMOTE' || true
set -euo pipefail
NEW_REV="$1"
PREV_REV="$2"
if [ "$(cat /srv/sebeop/REVISION)" != "$PREV_REV" ]; then
  echo "확인 이후 다른 담당자가 배포했습니다. 최신 판을 다시 확인하세요." >&2
  exit 1
fi
cd /srv/sebeop
DEPLOY_OK=0
restore_revision() {
  if [ "$DEPLOY_OK" != 1 ]; then
    echo "$PREV_REV" > REVISION
    echo "반영이 끝나지 않아 REVISION을 이전 판 $PREV_REV 으로 되돌렸습니다(서비스 상태: $(systemctl is-active sebeop || true))." >&2
  fi
}
trap restore_revision EXIT
PREV_FILES=""
if [ -f DEPLOY_FILES ]; then PREV_FILES="$(cat DEPLOY_FILES)"; fi
tar -xf - -C /srv/sebeop
if [ -n "$PREV_FILES" ] && [ -f DEPLOY_FILES ]; then
  comm -23 <(printf '%s\n' "$PREV_FILES" | sort) <(sort DEPLOY_FILES) | while IFS= read -r stale; do
    case "$stale" in ''|/*|..|../*|*/..|*/../*) continue ;; esac
    if [ -f "$stale" ]; then
      rm -f -- "$stale"
      rmdir -p --ignore-fail-on-non-empty -- "$(dirname "$stale")" 2>/dev/null || true
    fi
  done
fi
echo "$NEW_REV" > REVISION
chown -R sebeop:sebeop /srv/sebeop
sudo -u sebeop npm ci --omit=dev --no-audit --no-fund >/dev/null
systemctl restart sebeop
sudo -u sebeop env ANTHROPIC_API_KEY= node --env-file-if-exists=.env scripts/deploy-smoke.ts
systemctl is-active --quiet sebeop
DEPLOY_OK=1
journalctl -u sebeop -n 6 --no-pager | cut -c1-160
REMOTE
printf -v REMOTE_COMMAND 'flock -n /srv/sebeop-deploy.lock bash -c %q -- %q %q' "$REMOTE_SCRIPT" "$REV" "$BEFORE"
if ! git archive --add-file="$MANIFEST" "$MAIN" | "${SSH[@]}" "$REMOTE_COMMAND"; then
  cat >&2 <<GUIDE

배포가 실패했습니다. 서버 REVISION은 이전 판 $BEFORE 를 가리킵니다.
- 압축 해제 · npm ci에서 실패했으면 서비스는 이전 코드로 계속 돕니다(코드 파일은 일부 새 판일 수 있음).
- 재시작 뒤 검사에서 실패했으면 서비스는 새 코드($REV)로 돌고 있습니다. 먼저 상태를 봅니다:
    ssh -i $KEY $HOST "systemctl status sebeop --no-pager | head -12; journalctl -u sebeop -n 30 --no-pager"
- 이전 판으로 되돌리기(이전 판의 파일을 다시 풀고 의존성 설치 · 재시작):
    git archive $BEFORE | ssh -i $KEY $HOST "cd /srv/sebeop && tar -xf - && chown -R sebeop:sebeop . && sudo -u sebeop npm ci --omit=dev --no-audit --no-fund && systemctl restart sebeop"
  되돌린 뒤 원인을 고쳐 main에 올리고 bash scripts/deploy.sh 를 다시 실행합니다.
GUIDE
  exit 1
fi
