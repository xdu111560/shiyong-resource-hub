#!/usr/bin/env bash
set -euo pipefail
NODE_BIN="${NODE_BIN:-node}"
BACKUP_DIR="${BACKUP_DIR:?BACKUP_DIR is required}"
# A fresh backup is verified before an isolated restore. Never restore into DATA_DIR.
RESULT=$("$NODE_BIN" --no-warnings scripts/maintenance.js backup)
SNAPSHOT=$(printf '%s' "$RESULT" | "$NODE_BIN" -e "let s='';process.stdin.on('data',x=>s+=x).on('end',()=>console.log(JSON.parse(s).dir))")
TARGET=$(mktemp -d /tmp/shiyong-drill-XXXXXXXX)
rmdir "$TARGET"
"$NODE_BIN" --no-warnings scripts/maintenance.js drill "$SNAPSHOT" "$TARGET"
[[ "$TARGET" == /tmp/shiyong-drill-* && -d "$TARGET" && ! -L "$TARGET" ]]
rm -rf -- "$TARGET"
