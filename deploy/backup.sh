#!/usr/bin/env bash
set -euo pipefail
BACKUP_DIR=/var/backups/shiyong
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
OUT="$BACKUP_DIR/shiyong-$STAMP.db"
/opt/node22/bin/node - "$OUT" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const out = process.argv[2];
const db = new DatabaseSync('/var/lib/shiyong/data/shiyong.db');
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
const check = db.prepare('PRAGMA integrity_check').get();
if (!check || check.integrity_check !== 'ok') throw new Error('integrity check failed');
db.close();
NODE
chmod 600 "$OUT"
gzip -9 "$OUT"
for old in $(ls -1t "$BACKUP_DIR"/shiyong-*.db.gz 2>/dev/null | sed -n '15,$p'); do
  rm -f -- "$old"
done
echo "$(date -Is) backup ok $(basename "$OUT").gz"
