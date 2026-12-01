# 部署后台图标管理（I10）
#
# 用法（本机任意目录）：
#   pwsh -NoProfile -File deploy\deploy-icon-management.ps1 -Sha <提交>
#   必须显式指定 -Sha（例如 GitHub main 上的提交），其余可选：-SshUser root -SshHost 8.130.147.68 -KeyPath <私钥> -DryRun
#
# 流程：本地校验 → git archive 打包 → 远端预检 → 备份（DB/私有图标/应用副本）+ 计数演练
#      → 部署包哈希核对 → 覆盖代码 → npm ci --omit=dev → 重启 shiyong
#      → 线上计数/schema/health/401/图标核对 → 日志 evidence/admin-icon-management/deploy-log.txt
# 不改 DNS/SSH/Logo/开场；不用本地库覆盖线上。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Sha,
  [string]$SshUser = 'root',
  [string]$SshHost = '8.130.147.68',
  [string]$KeyPath = '',
  [string]$AppDir = '/srv/shiyong/app',
  [string]$DataDir = '/var/lib/shiyong/data',
  [string]$Service = 'shiyong',
  [string]$NodePath = '/opt/node22/bin/node',
  [string]$AppUser = 'shiyong',
  [string]$Domain = 'https://8-130-147-68.sslip.io',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repo 'evidence\admin-icon-management'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir 'deploy-log.txt'
$script:log = New-Object System.Collections.Generic.List[string]

function Say([string]$msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
  Write-Host $line
  $script:log.Add($line) | Out-Null
}

function Fail([string]$msg) {
  Say "FAILED: $msg"
  $script:log | Set-Content -Path $logFile -Encoding utf8
  throw $msg
}

if (-not $KeyPath) {
  $candidate = Join-Path (Split-Path -Parent $repo) '.deploy-ssh\shiyong_deploy_ed25519'
  if (Test-Path $candidate) { $KeyPath = $candidate }
}
if (-not $KeyPath) { Fail '找不到部署私钥，请用 -KeyPath 指定' }

$sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=25', '-i', $KeyPath, '-o', 'IdentitiesOnly=yes')
$sshTarget = "$SshUser@$SshHost"

function Remote([string]$scriptText) {
  $out = $scriptText | & ssh @sshArgs $sshTarget 'bash -s' 2>&1
  if ($LASTEXITCODE -ne 0) { throw "远端命令失败(exit $LASTEXITCODE):`n$($out -join "`n")" }
  return ($out -join "`n")
}

# 线上计数/schema 一次读全（生产没有 sqlite3 CLI，用 node:sqlite）
$countScript = @"
runuser -u $AppUser -- $NodePath --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
const one = (sql) => db.prepare(sql).get();
const r = one(\"SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL\");
const w = one(\"SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL\");
const s = one(\"SELECT COUNT(*) n FROM resources WHERE type='software' AND deleted_at IS NULL\");
const a = one('SELECT COUNT(*) n FROM admins');
const u = one('SELECT COUNT(*) n FROM submissions');
const v = one('PRAGMA user_version');
const safe = (sql) => { try { return one(sql).n; } catch { return null; } };
console.log(JSON.stringify({ resources: r.n, websites: w.n, software: s.n, admins: a.n, submissions: u.n, user_version: v.user_version, icons: safe('SELECT COUNT(*) n FROM resource_icons'), originals: safe('SELECT COUNT(*) n FROM resource_icon_originals') }));
db.close();
"
"@

try {
  Say "=== 部署 $Sha 到 ${sshTarget}:$AppDir（服务 $Service）==="

  Push-Location $repo
  $head = (& git rev-parse HEAD).Trim()
  if ($head -ne $Sha) { Fail "本地 HEAD ($head) 不是要部署的提交 ($Sha)" }
  $dirty = @(& git status --porcelain | Where-Object {
      $_ -and $_ -notmatch '^\s*M\s+README\.md$' -and $_ -notmatch 'docs/local-online-operations\.md' -and $_ -notmatch 'tasks/local-online-maintenance-guide/'
    })
  if ($dirty.Count -gt 0) { Fail "工作区不干净，拒绝部署：`n$($dirty -join "`n")" }
  Say "本地校验通过：HEAD=$head，工作区干净（用户自有的 README.md / docs/local-online-operations.md / tasks/local-online-maintenance-guide/ 不参与部署）"

  $tmpDir = Join-Path $repo 'tmp'
  New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
  $pkg = Join-Path $tmpDir "deploy-$Sha.tar.gz"
  & git archive --format=tar.gz -o $pkg $Sha
  if ($LASTEXITCODE -ne 0) { Fail 'git archive 失败' }
  $pkgHash = (Get-FileHash -Path $pkg -Algorithm SHA256).Hash.ToLower()
  Say "部署包 $pkg（$((Get-Item $pkg).Length) B，SHA-256 $pkgHash）"

  $pre = Remote @"
set -e
echo "host=`$(hostname)"
echo "node=`$($NodePath -v 2>/dev/null || echo none)"
echo "service=`$(systemctl is-active $Service)"
echo "appdir=`$([ -d $AppDir ] && echo yes || echo no)"
echo "datadir=`$([ -d $DataDir ] && echo yes || echo no)"
"@
  $pre | ForEach-Object { Say "远端预检：$_" }

  $before = (Remote $countScript).Trim()
  Say "部署前计数：$before"

  if ($DryRun) {
    Say 'DryRun：预检与计数完成，未备份、未上传、未重启'
    return
  }

  # ---------- 备份 ----------
  $backupOut = Remote @"
set -e
TS=`$(date -u +%Y%m%dT%H%M%SZ)
DIR=$AppDir/backups/predeploy-`$TS
mkdir -p "`$DIR"
chown ${AppUser}:${AppUser} "`$DIR"
runuser -u $AppUser -- $NodePath --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
db.exec(\"VACUUM INTO '`$DIR/shiyong.db'\");
db.close();
"
tar -czf "`$DIR/app-predeploy-`$TS.tar.gz" -C $AppDir --exclude=backups --exclude=data --exclude=uploads .
[ -d $DataDir/private-icons ] && tar -czf "`$DIR/private-icons.tar.gz" -C $DataDir private-icons || true
[ -d $DataDir/resource-icons ] && tar -czf "`$DIR/resource-icons.tar.gz" -C $DataDir resource-icons || true
cd "`$DIR"
sha256sum $(ls | grep -v '^SHA256SUMS
chown -R ${AppUser}:${AppUser} "`$DIR"
echo "BACKUP=`$DIR"
cat SHA256SUMS
"@
  $backupOut | ForEach-Object { Say "备份：$_" }
  $backupPath = (($backupOut -split "`n" | Where-Object { $_ -like 'BACKUP=*' })[0] -replace '^BACKUP=', '')
  if (-not $backupPath) { Fail '没拿到备份目录' }

  # ---------- 上传 + 校验 ----------
  $remotePkg = "/tmp/deploy-$Sha.tar.gz"
  & scp @sshArgs $pkg "${sshTarget}:$remotePkg"
  if ($LASTEXITCODE -ne 0) { Fail 'scp 上传失败' }
  $remoteHash = (Remote "sha256sum '$remotePkg' | cut -d' ' -f1").Trim()
  if ($remoteHash -ne $pkgHash) { Fail "远端部署包哈希不符：$remoteHash != $pkgHash" }
  Say "远端部署包哈希一致：$remoteHash"

  # ---------- 隔离演练：用新代码对备份数据库副本真正跑一次迁移，通过才动线上 ----------
  $rehearsalOut = Remote @"
set -e
TS=`$(date -u +%Y%m%dT%H%M%SZ)
REH=$AppDir/.rehearsal-`$TS
RD=`$REH/data
mkdir -p "`$REH" "`$RD"
tar -xzf '$remotePkg' -C "`$REH" --no-same-owner
chown -R ${AppUser}:${AppUser} "`$REH"
cp '$backupPath/shiyong.db' "`$RD/shiyong.db"
[ -d $DataDir/private-icons ] && cp -a $DataDir/private-icons "`$RD/private-icons"
[ -d $DataDir/resource-icons ] && cp -a $DataDir/resource-icons "`$RD/resource-icons"
mkdir -p "`$RD/uploads"
chown -R ${AppUser}:${AppUser} "`$RD"
cd "`$REH"
runuser -u $AppUser -- env PATH="`$(dirname $NodePath):/usr/local/bin:/usr/bin:/bin" npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -n 5
DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" runuser -u $AppUser -- env DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" $NodePath --input-type=module -e "
const db = await import('./server/db.js');
db.initDb();
const icons = await import('./server/icons.js');
const migrated = await icons.migrateLegacyIcons();
const one = (sql) => db.q.get(sql);
const r = one(\"SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL\");
const w = one(\"SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL\");
const s = one(\"SELECT COUNT(*) n FROM resources WHERE type='software' AND deleted_at IS NULL\");
const a = one('SELECT COUNT(*) n FROM admins');
const u = one('SELECT COUNT(*) n FROM submissions');
const v = one('PRAGMA user_version');
const ic = one('SELECT COUNT(*) n FROM resource_icons');
const io = one('SELECT COUNT(*) n FROM resource_icon_originals');
const pub = icons.publicLegacyFiles().size;
const out = { resources: r.n, websites: w.n, software: s.n, admins: a.n, submissions: u.n, user_version: v.user_version, icons: ic.n, originals: io.n, legacyPublic: pub, migrated: migrated.migrated };
console.log('REHEARSAL=' + JSON.stringify(out));
db.closeDb();
if (out.user_version !== 8) { console.error('演练失败：schema 版本不是 8'); process.exit(3); }
"
echo "REHDONE"
rm -rf "`$REH"
"@
  $rehearsalOut | ForEach-Object { Say "演练：$_" }
  if ($rehearsalOut -notmatch 'REHDONE') { Fail '隔离演练未完成（已中止，未覆盖线上代码）' }
  $rehearsalCounts = (($rehearsalOut -split "`n" | Where-Object { $_ -like 'REHEARSAL=*' })[0] -replace '^REHEARSAL=', '')
  if (-not $rehearsalCounts) { Fail '演练没有输出计数（已中止）' }
  $reh = $rehearsalCounts | ConvertFrom-Json
  $beforeJson = $before | ConvertFrom-Json -ErrorAction SilentlyContinue
  if ($beforeJson) {
    foreach ($key in @('resources', 'websites', 'software', 'admins', 'submissions')) {
      if ([int]$reh.$key -ne [int]$beforeJson.$key) {
        Fail "演练后 $key 计数变化：$($beforeJson.$key) → $($reh.$key)（已中止，未覆盖线上代码）"
      }
    }
  }
  if ([int]$reh.user_version -ne 8) { Fail "演练后 schema 版本 $($reh.user_version) 不是 8（已中止）" }
  Say "隔离演练通过：新代码在备份副本上完成 v8 迁移，资源/软件/管理员/投稿计数不变，图标 $($reh.icons) 条、原有 $($reh.originals) 条、可公开旧图 $($reh.legacyPublic) 个"

  # ---------- 覆盖代码 ----------
  Remote @"
set -e
tar -xzf '$remotePkg' -C $AppDir --no-same-owner
chown -R ${AppUser}:${AppUser} $AppDir --no-dereference 2>/dev/null || true
echo extracted
"@ | Out-Null
  Say "代码已覆盖到 $AppDir（data/uploads/backups 不在包内）"

  # ---------- 依赖 + 重启 ----------
  $npmOut = Remote @"
set -e
cd $AppDir
runuser -u $AppUser -- env PATH="`$(dirname $NodePath):/usr/local/bin:/usr/bin:/bin" npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -n 10
$NodePath -e "const s=require('sharp'); console.log('sharp ok vips=' + s.versions.vips)"
"@
  $npmOut | ForEach-Object { Say "依赖：$_" }

  Remote "set -e; systemctl restart $Service; sleep 3; systemctl is-active $Service" | ForEach-Object { Say "服务：$_" }

  $after = (Remote $countScript).Trim()
  Say "部署后计数：$after"

  # ---------- 公网核对 ----------
  foreach ($p in @('/api/health', '/', '/websites', '/software', '/admin')) {
    $code = 'ERR'
    try { $code = (Invoke-WebRequest -Uri "$Domain$p" -Method Get -MaximumRedirection 3 -TimeoutSec 25 -UseBasicParsing).StatusCode }
    catch { $code = $_.Exception.Response.StatusCode.value__ }
    Say "公网 $p -> $code"
  }
  try {
    $r = Invoke-WebRequest -Uri "$Domain/api/admin/stats" -TimeoutSec 20 -UseBasicParsing
    Say "公网 /api/admin/stats -> $($r.StatusCode)（应为 401）"
  } catch {
    Say "公网 /api/admin/stats -> $($_.Exception.Response.StatusCode.value__)（应为 401）"
  }

  $iconFile = (Remote @"
runuser -u $AppUser -- $NodePath --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
const row = db.prepare(\"SELECT i.file_name f FROM resource_icons i JOIN resources r ON r.id = i.resource_id WHERE r.deleted_at IS NULL AND r.status = 'published' LIMIT 1\").get();
console.log(row ? row.f : '');
db.close();
"
"@).Trim()
  if ($iconFile) {
    try {
      $r2 = Invoke-WebRequest -Uri "$Domain/media/icons/$iconFile" -TimeoutSec 20 -UseBasicParsing
      Say "公网图标 /media/icons/$iconFile -> $($r2.StatusCode) $($r2.Headers['Content-Type']) cache=$($r2.Headers['Cache-Control'])"
    } catch { Say "公网图标请求失败：$($_.Exception.Message)" }
  } else {
    Say '公网图标：库里暂无可公开图标'
  }

  Say "=== 完成：备份 $backupPath；部署包 SHA-256 $pkgHash ==="
} catch {
  Say "错误：$($_.Exception.Message)"
  throw
} finally {
  Pop-Location -ErrorAction SilentlyContinue
  $script:log | Set-Content -Path $logFile -Encoding utf8
  Write-Host "日志：$logFile"
}) > SHA256SUMS
chown -R ${AppUser}:${AppUser} "`$DIR"
echo "BACKUP=`$DIR"
cat SHA256SUMS
"@
  $backupOut | ForEach-Object { Say "备份：$_" }
  $backupPath = (($backupOut -split "`n" | Where-Object { $_ -like 'BACKUP=*' })[0] -replace '^BACKUP=', '')
  if (-not $backupPath) { Fail '没拿到备份目录' }

  # ---------- 上传 + 校验 ----------
  $remotePkg = "/tmp/deploy-$Sha.tar.gz"
  & scp @sshArgs $pkg "${sshTarget}:$remotePkg"
  if ($LASTEXITCODE -ne 0) { Fail 'scp 上传失败' }
  $remoteHash = (Remote "sha256sum '$remotePkg' | cut -d' ' -f1").Trim()
  if ($remoteHash -ne $pkgHash) { Fail "远端部署包哈希不符：$remoteHash != $pkgHash" }
  Say "远端部署包哈希一致：$remoteHash"

  # ---------- 隔离演练：用新代码对备份数据库副本真正跑一次迁移，通过才动线上 ----------
  $rehearsalOut = Remote @"
set -e
TS=`$(date -u +%Y%m%dT%H%M%SZ)
REH=$AppDir/.rehearsal-`$TS
RD=`$REH/data
mkdir -p "`$REH" "`$RD"
tar -xzf '$remotePkg' -C "`$REH" --no-same-owner
chown -R ${AppUser}:${AppUser} "`$REH"
cp '$backupPath/shiyong.db' "`$RD/shiyong.db"
[ -d $DataDir/private-icons ] && cp -a $DataDir/private-icons "`$RD/private-icons"
[ -d $DataDir/resource-icons ] && cp -a $DataDir/resource-icons "`$RD/resource-icons"
mkdir -p "`$RD/uploads"
chown -R ${AppUser}:${AppUser} "`$RD"
cd "`$REH"
runuser -u $AppUser -- env PATH="`$(dirname $NodePath):/usr/local/bin:/usr/bin:/bin" npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -n 5
DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" runuser -u $AppUser -- env DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" $NodePath --input-type=module -e "
const db = await import('./server/db.js');
db.initDb();
const icons = await import('./server/icons.js');
const migrated = await icons.migrateLegacyIcons();
const one = (sql) => db.q.get(sql);
const r = one(\"SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL\");
const w = one(\"SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL\");
const s = one(\"SELECT COUNT(*) n FROM resources WHERE type='software' AND deleted_at IS NULL\");
const a = one('SELECT COUNT(*) n FROM admins');
const u = one('SELECT COUNT(*) n FROM submissions');
const v = one('PRAGMA user_version');
const ic = one('SELECT COUNT(*) n FROM resource_icons');
const io = one('SELECT COUNT(*) n FROM resource_icon_originals');
const pub = icons.publicLegacyFiles().size;
const out = { resources: r.n, websites: w.n, software: s.n, admins: a.n, submissions: u.n, user_version: v.user_version, icons: ic.n, originals: io.n, legacyPublic: pub, migrated: migrated.migrated };
console.log('REHEARSAL=' + JSON.stringify(out));
db.closeDb();
if (out.user_version !== 8) { console.error('演练失败：schema 版本不是 8'); process.exit(3); }
"
echo "REHDONE"
rm -rf "`$REH"
"@
  $rehearsalOut | ForEach-Object { Say "演练：$_" }
  if ($rehearsalOut -notmatch 'REHDONE') { Fail '隔离演练未完成（已中止，未覆盖线上代码）' }
  $rehearsalCounts = (($rehearsalOut -split "`n" | Where-Object { $_ -like 'REHEARSAL=*' })[0] -replace '^REHEARSAL=', '')
  if (-not $rehearsalCounts) { Fail '演练没有输出计数（已中止）' }
  $reh = $rehearsalCounts | ConvertFrom-Json
  $beforeJson = $before | ConvertFrom-Json -ErrorAction SilentlyContinue
  if ($beforeJson) {
    foreach ($key in @('resources', 'websites', 'software', 'admins', 'submissions')) {
      if ([int]$reh.$key -ne [int]$beforeJson.$key) {
        Fail "演练后 $key 计数变化：$($beforeJson.$key) → $($reh.$key)（已中止，未覆盖线上代码）"
      }
    }
  }
  if ([int]$reh.user_version -ne 8) { Fail "演练后 schema 版本 $($reh.user_version) 不是 8（已中止）" }
  Say "隔离演练通过：新代码在备份副本上完成 v8 迁移，资源/软件/管理员/投稿计数不变，图标 $($reh.icons) 条、原有 $($reh.originals) 条、可公开旧图 $($reh.legacyPublic) 个"

  # ---------- 覆盖代码 ----------
  Remote @"
set -e
tar -xzf '$remotePkg' -C $AppDir --no-same-owner
chown -R ${AppUser}:${AppUser} $AppDir --no-dereference 2>/dev/null || true
echo extracted
"@ | Out-Null
  Say "代码已覆盖到 $AppDir（data/uploads/backups 不在包内）"

  # ---------- 依赖 + 重启 ----------
  $npmOut = Remote @"
set -e
cd $AppDir
runuser -u $AppUser -- env PATH="`$(dirname $NodePath):/usr/local/bin:/usr/bin:/bin" npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -n 10
$NodePath -e "const s=require('sharp'); console.log('sharp ok vips=' + s.versions.vips)"
"@
  $npmOut | ForEach-Object { Say "依赖：$_" }

  Remote "set -e; systemctl restart $Service; sleep 3; systemctl is-active $Service" | ForEach-Object { Say "服务：$_" }

  $after = (Remote $countScript).Trim()
  Say "部署后计数：$after"

  # ---------- 公网核对 ----------
  foreach ($p in @('/api/health', '/', '/websites', '/software', '/admin')) {
    $code = 'ERR'
    try { $code = (Invoke-WebRequest -Uri "$Domain$p" -Method Get -MaximumRedirection 3 -TimeoutSec 25 -UseBasicParsing).StatusCode }
    catch { $code = $_.Exception.Response.StatusCode.value__ }
    Say "公网 $p -> $code"
  }
  try {
    $r = Invoke-WebRequest -Uri "$Domain/api/admin/stats" -TimeoutSec 20 -UseBasicParsing
    Say "公网 /api/admin/stats -> $($r.StatusCode)（应为 401）"
  } catch {
    Say "公网 /api/admin/stats -> $($_.Exception.Response.StatusCode.value__)（应为 401）"
  }

  $iconFile = (Remote @"
runuser -u $AppUser -- $NodePath --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
const row = db.prepare(\"SELECT i.file_name f FROM resource_icons i JOIN resources r ON r.id = i.resource_id WHERE r.deleted_at IS NULL AND r.status = 'published' LIMIT 1\").get();
console.log(row ? row.f : '');
db.close();
"
"@).Trim()
  if ($iconFile) {
    try {
      $r2 = Invoke-WebRequest -Uri "$Domain/media/icons/$iconFile" -TimeoutSec 20 -UseBasicParsing
      Say "公网图标 /media/icons/$iconFile -> $($r2.StatusCode) $($r2.Headers['Content-Type']) cache=$($r2.Headers['Cache-Control'])"
    } catch { Say "公网图标请求失败：$($_.Exception.Message)" }
  } else {
    Say '公网图标：库里暂无可公开图标'
  }

  Say "=== 完成：备份 $backupPath；部署包 SHA-256 $pkgHash ==="
} catch {
  Say "错误：$($_.Exception.Message)"
  throw
} finally {
  Pop-Location -ErrorAction SilentlyContinue
  $script:log | Set-Content -Path $logFile -Encoding utf8
  Write-Host "日志：$logFile"
}