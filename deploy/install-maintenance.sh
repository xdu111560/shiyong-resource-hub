#!/usr/bin/env bash
# Run as root after deploying a tested commit. No credentials are embedded here.
# All host-specific values come from the environment; nothing is defaulted to a real server path.
set -euo pipefail
APP_DIR="${APP_DIR:?set APP_DIR, e.g. /srv/<app>}"
APP_USER="${APP_USER:?set APP_USER (service account name)}"
NODE_BIN="${NODE_BIN:?set NODE_BIN, e.g. /opt/node/bin/node}"
DATA_DIR="${DATA_DIR:?set DATA_DIR, e.g. /var/lib/<app>/data}"
UPLOADS_DIR="${UPLOADS_DIR:?set UPLOADS_DIR, e.g. /var/lib/<app>/uploads}"
BACKUP_DIR="${BACKUP_DIR:-${DATA_DIR%/data}/backups/snapshots}"
for item in "$APP_DIR" "$NODE_BIN" "$DATA_DIR" "$UPLOADS_DIR" "$BACKUP_DIR"; do
  [[ "$item" =~ ^/[a-zA-Z0-9_./-]+$ && "$item" != *..* ]] || { echo 'Unsafe installation path'; exit 1; }
done
[[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || exit 1
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$BACKUP_DIR" "$DATA_DIR/maintenance"
for job in backup quality health drill; do
  case "$job" in
    backup) command="$NODE_BIN --no-warnings scripts/maintenance.js backup"; schedule='OnCalendar=*-*-* 03:20:00';;
    quality) command="$NODE_BIN --no-warnings scripts/audit-resources.js"; schedule='OnCalendar=Sun *-*-* 04:10:00';;
    health) command="$NODE_BIN --no-warnings scripts/maintenance.js health"; schedule=$'OnBootSec=2min\nOnUnitActiveSec=1min';;
    drill) command='/bin/bash deploy/restore-drill.sh'; schedule='OnCalendar=*-*-01 04:40:00';;
  esac
  cat > "/etc/systemd/system/shiyong-$job.service" <<EOF
[Unit]
Description=Shiyong $job maintenance
After=network-online.target
[Service]
Type=oneshot
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
Environment=DATA_DIR=$DATA_DIR
Environment=UPLOADS_DIR=$UPLOADS_DIR
Environment=BACKUP_DIR=$BACKUP_DIR
Environment=NODE_BIN=$NODE_BIN
Environment=PORT=4173
EnvironmentFile=-/etc/shiyong-maintenance.env
ExecStart=$command
UMask=0077
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR $BACKUP_DIR
PrivateTmp=true
TimeoutStartSec=300
EOF
  cat > "/etc/systemd/system/shiyong-$job.timer" <<EOF
[Unit]
Description=Schedule Shiyong $job
[Timer]
$schedule
Persistent=true
AccuracySec=15s
[Install]
WantedBy=timers.target
EOF
done
systemd-analyze verify /etc/systemd/system/shiyong-{backup,quality,health,drill}.{service,timer}
systemctl daemon-reload
systemctl enable --now shiyong-{backup,quality,health,drill}.timer
systemctl list-timers 'shiyong-*' --no-pager
