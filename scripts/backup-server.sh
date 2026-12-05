#!/usr/bin/env bash
# Invoked by systemd. A short cold copy produces a consistent application snapshot.
set -euo pipefail
umask 077
exec 9>/srv/sebeop-deploy.lock
# A deployment or the other backup may hold the lock (both timers catch up together after a reboot; a long Sunday
# daily run overlaps the full run). Wait instead of skipping that day's backup; TimeoutStartSec of both services
# includes this wait.
flock -w 1800 9 || { echo 'Deployment or backup still active after 30 minutes'; exit 1; }
KIND="${1:-daily}"
[[ "$KIND" == daily || "$KIND" == full ]] || exit 2
DEST=/srv/sebeop-backups
PUB=/etc/sebeop-backup/public.pem
PARTS="auth answers events events-text logs quota billing ai digest stats"
test -s "$PUB"
mkdir -p "$DEST"
chmod 700 "$DEST"
# Leftovers of a run systemd killed (stage copy; plaintext payload of versions before 2026-10-17) are removed while
# we hold the lock, before new space is used.
rm -rf -- /srv/sebeop-backup-stage.* /tmp/sebeop-pack-*
# Free space for the stage copy and the encrypted archive is confirmed before the service is stopped.
if [ "$KIND" = full ]; then
  NEED="$(du -sb /srv/sebeop-data | cut -f1)"
else
  NEED=0
  for part in $PARTS; do
    if [ -e "/srv/sebeop-data/$part" ]; then NEED=$((NEED + $(du -sb "/srv/sebeop-data/$part" | cut -f1))); fi
  done
fi
AVAIL="$(df --output=avail -B1 /srv | tail -n 1 | tr -d ' ')"
if [ "$AVAIL" -lt $((NEED * 2)) ]; then
  echo "Not enough free space on /srv: need $((NEED * 2)) bytes for a $KIND backup, available $AVAIL"
  exit 3
fi
STAGE="$(mktemp -d /srv/sebeop-backup-stage.XXXXXX)"
RESTART=0
cleanup() { if [ "$RESTART" = 1 ]; then systemctl start sebeop; fi; rm -f /srv/sebeop-data/backup-maintenance; rm -rf -- "$STAGE"; }
trap cleanup EXIT
systemctl is-active --quiet sebeop
touch /srv/sebeop-data/backup-maintenance
# Avoid interrupting a paid answer. A skipped/failed run appears as overdue in the admin page.
START_US="$(systemctl show sebeop -p ExecMainStartTimestampMonotonic --value)"
node --input-type=module - "$START_US" <<'CHECK'
import fs from 'node:fs';
const boot=Date.now()-Number(fs.readFileSync('/proc/uptime','utf8').split(' ')[0])*1000;
const start=boot+Number(process.argv[2])/1000;
const root='/srv/sebeop-data/answers';
function walk(p){for(const f of fs.readdirSync(p,{withFileTypes:true})){const n=p+'/'+f.name;if(f.isDirectory())walk(n);else if(f.name.endsWith('.json')){const r=JSON.parse(fs.readFileSync(n,'utf8'));if(r.status==='running'&&Date.parse(r.startedAt)>=start-1000)throw Error('Active answer: backup deferred');}}}
if(fs.existsSync(root))walk(root);
const runtime='/srv/sebeop-data/runtime';
if(fs.existsSync(runtime))for(const f of fs.readdirSync(runtime))if(/^ai-.*\.json$/.test(f)){const r=JSON.parse(fs.readFileSync(runtime+'/'+f,'utf8'));if(Date.parse(r.at)>=start-1000)throw Error('Active AI summary: backup deferred');}
CHECK
RESTART=1
systemctl stop sebeop
mkdir "$STAGE/data" "$STAGE/config"
if [ "$KIND" = full ]; then
  cp -a --reflink=auto /srv/sebeop-data/. "$STAGE/data/"
else
  for part in $PARTS; do
    if [ -e "/srv/sebeop-data/$part" ]; then cp -a --reflink=auto "/srv/sebeop-data/$part" "$STAGE/data/"; fi
  done
fi
# Locks are process state, not application data. Never resurrect them during recovery.
rm -f "$STAGE/data/auth/users.lock" "$STAGE/data/quota/write.lock"
rm -f "$STAGE/data/backup-maintenance"
rm -rf -- "$STAGE/data/runtime"
cp /srv/sebeop/.env "$STAGE/config/app.env"
cp /srv/sebeop/REVISION "$STAGE/config/REVISION"
systemctl cat sebeop > "$STAGE/config/sebeop.service.txt"
if [ -f /etc/caddy/Caddyfile ]; then cp /etc/caddy/Caddyfile "$STAGE/config/Caddyfile"; fi
systemctl start sebeop
RESTART=0
rm -f /srv/sebeop-data/backup-maintenance
NAME="sebeop-$(date -u +%Y%m%dT%H%M%SZ)-$KIND.sbk"
node /srv/sebeop/scripts/backup.mjs pack "$STAGE" "$DEST/$NAME" "$PUB" "$KIND"
# Keep daily snapshots for 35 days, full snapshots for 28 days. Never prune before successful pack.
find "$DEST" -maxdepth 1 -type f -name '*-daily.sbk*' -mtime +35 -delete
find "$DEST" -maxdepth 1 -type f -name '*-full.sbk*' -mtime +28 -delete
# Created here under umask 077 the stats directory would be root-only and the service could not read backup.json.
test -d /srv/sebeop-data/stats || install -d -o sebeop -g sebeop -m 0750 /srv/sebeop-data/stats
node -e 'const fs=require("fs"); const p="/srv/sebeop-data/stats/backup.json";fs.writeFileSync(p+".tmp",JSON.stringify({at:new Date().toISOString(),kind:process.argv[1],file:process.argv[2]}),{mode:0o600});fs.renameSync(p+".tmp",p)' "$KIND" "$NAME"
chown sebeop:sebeop /srv/sebeop-data/stats/backup.json
