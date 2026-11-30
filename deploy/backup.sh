#!/usr/bin/env bash
# 数据库每日备份示例：VACUUM INTO + integrity_check + gzip，保留最近 14 份。
# 路径与 Node 可执行文件都可用环境变量覆盖，仓库里不写死任何生产环境信息。
set -euo pipefail

APP_NAME="${APP_NAME:-shiyong}"
DATA_DIR="${DATA_DIR:-/var/lib/${APP_NAME}/data}"
DB_FILE="${DB_FILE:-${DATA_DIR}/${APP_NAME}.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/${APP_NAME}}"
NODE_BIN="${NODE_BIN:-node}"
STAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
OUT="$BACKUP_DIR/${APP_NAME}-$STAMP.db"

"$NODE_BIN" - "$DB_FILE" "$OUT" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const [dbFile, out] = process.argv.slice(2);
const db = new DatabaseSync(dbFile);
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
const check = db.prepare('PRAGMA integrity_check').get();
if (!check || check.integrity_check !== 'ok') throw new Error('integrity check failed');
db.close();
NODE

chmod 600 "$OUT"
gzip -9 "$OUT"
for old in $(ls -1t "$BACKUP_DIR"/${APP_NAME}-*.db.gz 2>/dev/null | sed -n '15,$p'); do
  rm -f -- "$old"
done
echo "$(date -Is) backup ok $(basename "$OUT").gz"
