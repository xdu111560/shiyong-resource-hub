# 部署后台图标管理（I10）
#
# 用法（本机任意目录）：
#   pwsh -NoProfile -File deploy\deploy-icon-management.ps1 -Sha <提交>
#   必须显式指定 -Sha（例如 GitHub main 上的提交）。生产地址、SSH 目标、服务器目录与
#   服务名都不进仓库：请用环境变量（见 docs/deploy-aliyun.md「部署参数」）或同名参数传入。
#
# 流程：本地校验 → git archive 打包 → 远端预检 → 备份（DB/私有图标/应用副本）+ 计数演练
#      → 部署包哈希核对 → 覆盖代码 → npm ci --omit=dev → 重启服务
#      → 线上计数/schema/health/401/图标核对 → 日志写到仓库外的部署日志目录
# 不改 DNS/SSH/Logo/开场；不用本地库覆盖线上。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Sha,
  [string]$SshUser = $env:SHIYONG_SSH_USER,
  [string]$SshHost = $env:SHIYONG_SSH_HOST,
  [string]$KeyPath = $env:SHIYONG_DEPLOY_KEY,
  [string]$AppDir = $env:SHIYONG_APP_DIR,
  [string]$DataDir = $env:SHIYONG_DATA_DIR,
  [string]$Service = $env:SHIYONG_SERVICE,
  [string]$NodePath = $env:SHIYONG_NODE,
  [string]$AppUser = $env:SHIYONG_APP_USER,
  [string]$Domain = $env:SHIYONG_BASE_URL,
  [switch]$UseSshConfig,
  [string]$LogDir = $env:SHIYONG_DEPLOY_LOG_DIR,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$schemaSource = Join-Path $repo 'server\db.js'
$schemaMatch = [regex]::Match([System.IO.File]::ReadAllText($schemaSource), 'SCHEMA_VERSION = (\d+)')
if (-not $schemaMatch.Success) { throw "无法从 $schemaSource 读取 SCHEMA_VERSION" }
$Schema = [int]$schemaMatch.Groups[1].Value

# 生产参数一律由部署机显式提供；缺参数就停，绝不回落到仓库里的默认值。
$missing = New-Object System.Collections.Generic.List[string]
if (-not $SshHost) { $missing.Add('SshHost / SHIYONG_SSH_HOST') }
if (-not $UseSshConfig -and -not $SshUser) { $missing.Add('SshUser / SHIYONG_SSH_USER') }
if (-not $AppDir) { $missing.Add('AppDir / SHIYONG_APP_DIR') }
if (-not $DataDir) { $missing.Add('DataDir / SHIYONG_DATA_DIR') }
if (-not $Service) { $missing.Add('Service / SHIYONG_SERVICE') }
if (-not $NodePath) { $missing.Add('NodePath / SHIYONG_NODE') }
if (-not $AppUser) { $missing.Add('AppUser / SHIYONG_APP_USER') }
if (-not $Domain) { $missing.Add('Domain / SHIYONG_BASE_URL') }
if ($missing.Count -gt 0) {
  throw "缺少部署参数（生产地址与服务器路径不在仓库内）：$($missing -join ', ')。请用参数或环境变量提供，例如 `$env:SHIYONG_SSH_HOST='<ssh-host>'。"
}

# 日志默认写到仓库外，避免把部署日志（含主机名/真实路径）提交进公开仓库。
if (-not $LogDir) { $LogDir = Join-Path ([System.IO.Path]::GetTempPath()) 'shiyong-deploy-logs' }
$logDir = $LogDir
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

if ($UseSshConfig) {
  # 使用 ~/.ssh/config 里已授权的 Host 别名（密钥由 ssh 自己挑选，脚本不接触私钥路径）
  $sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=25')
  $sshTarget = $SshHost
} else {
  if (-not $KeyPath) { Fail '找不到部署私钥：请用 -KeyPath 或环境变量 SHIYONG_DEPLOY_KEY 指定，或改用 -UseSshConfig -SshHost <config 里的别名>' }
  $sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=25', '-i', $KeyPath, '-o', 'IdentitiesOnly=yes')
  $sshTarget = "$SshUser@$SshHost"
}

function Remote([string]$scriptText) {
  $text = ($scriptText -replace "`r`n", "`n")
  if (-not $text.EndsWith("`n")) { $text += "`n" }
  # 远端先 tr -d '\r' 再交给 bash：Windows 管道会给最后一行补 CRLF，不清掉会污染最后一条命令
  $out = $text | & ssh @sshArgs $sshTarget "tr -d '\r' | bash -s" 2>&1
  if ($LASTEXITCODE -ne 0) { throw "远端命令失败(exit $LASTEXITCODE):`n$($out -join "`n")" }
  return ($out -join "`n")
}

# 线上计数/schema 一次读全（生产没有 sqlite3 CLI，用 node:sqlite）
$countScript = @"
runuser -u $AppUser -- $NodePath --no-warnings --input-type=module -e "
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

  $beforeRaw = (Remote $countScript).Trim()
  $before = (@($beforeRaw -split "`n" | Where-Object { $_ -match '^\{.*\}$' }))[-1]
  Say "部署前计数：$before"
  $beforeJson = $null
  if ($before) {
    try { $beforeJson = $before | ConvertFrom-Json } catch { $beforeJson = $null }
  }
  if (-not $beforeJson) { Fail '部署前无法读取线上计数（拒绝继续）' }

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
runuser -u $AppUser -- $NodePath --no-warnings --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
db.exec(\"VACUUM INTO '`$DIR/shiyong.db'\");
db.close();
"
tar -czf "`$DIR/app-predeploy-`$TS.tar.gz" -C $AppDir --exclude=backups --exclude=data --exclude=uploads .
[ -d $DataDir/private-icons ] && tar -czf "`$DIR/private-icons.tar.gz" -C $DataDir private-icons || true
[ -d $DataDir/resource-icons ] && tar -czf "`$DIR/resource-icons.tar.gz" -C $DataDir resource-icons || true
# 投稿附件与访客头像同样是用户数据：存在就一起备份，缺失时跳过（老版本目录结构里可能没有）。
[ -d $DataDir/private-submissions ] && tar -czf "`$DIR/private-submissions.tar.gz" -C $DataDir private-submissions || true
[ -d $DataDir/visitor-avatars ] && tar -czf "`$DIR/visitor-avatars.tar.gz" -C $DataDir visitor-avatars || true
cd "`$DIR"
ls | grep -v '^SHA256SUMS$' | xargs -r sha256sum > SHA256SUMS
chown -R ${AppUser}:${AppUser} "`$DIR"
echo "BACKUP=`$DIR"
cat SHA256SUMS
"@
  $backupOut | ForEach-Object { Say "备份：$_" }
  $backupPath = ((@($backupOut -split "`n" | Where-Object { $_ -like 'BACKUP=*' }))[0] -replace '^BACKUP=', '')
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
DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" runuser -u $AppUser -- env DATA_DIR="`$RD" UPLOADS_DIR="`$RD/uploads" PRIVATE_ICONS_DIR="`$RD/private-icons" $NodePath --no-warnings --input-type=module -e "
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
if (out.user_version !== $($Schema)) { console.error('演练失败：schema 版本不是 $($Schema)'); process.exit(3); }
"
echo "REHDONE"
rm -rf "`$REH"
"@
  $rehearsalOut | ForEach-Object { Say "演练：$_" }
  if ($rehearsalOut -notmatch 'REHDONE') { Fail '隔离演练未完成（已中止，未覆盖线上代码）' }
  $rehearsalCounts = ((@($rehearsalOut -split "`n" | Where-Object { $_ -like 'REHEARSAL=*' }))[0] -replace '^REHEARSAL=', '')
  if (-not $rehearsalCounts) { Fail '演练没有输出计数（已中止）' }
  $reh = $rehearsalCounts | ConvertFrom-Json
  foreach ($key in @('resources', 'websites', 'software', 'admins', 'submissions')) {
    if ([int]$reh.$key -ne [int]$beforeJson.$key) {
      Fail "演练后 $key 计数变化：$($beforeJson.$key) → $($reh.$key)（已中止，未覆盖线上代码）"
    }
  }
  if ([int]$reh.user_version -ne $Schema) { Fail "演练后 schema 版本 $($reh.user_version) 不是 $Schema（已中止）" }
  Say "隔离演练通过：新代码在备份副本上完成 v$Schema 迁移，资源/软件/管理员/投稿计数不变，图标 $($reh.icons) 条、原有 $($reh.originals) 条、可公开旧图 $($reh.legacyPublic) 个"

  # ---------- 覆盖代码 ----------
  Remote @"
set -e
tar -xzf '$remotePkg' -C $AppDir --no-same-owner
chown -R ${AppUser}:${AppUser} $AppDir --no-dereference 2>/dev/null || true
echo extracted
"@ | Out-Null
  Say "代码已覆盖到 $AppDir（data/uploads/backups 不在包内）"

  # ---------- 线上文件哈希 == 本次提交（部署包）----------
  $pkgFiles = @(& tar -tzf $pkg | Where-Object { $_ -and -not $_.EndsWith('/') })
  $extractDir = Join-Path $tmpDir "extract-$Sha"
  if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }
  New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
  & tar -xzf $pkg -C $extractDir
  if ($LASTEXITCODE -ne 0) { Fail '本地解包失败，无法核对部署文件哈希' }
  $localHashes = @{}
  foreach ($f in $pkgFiles) { $localHashes[$f] = (Get-FileHash -Path (Join-Path $extractDir $f) -Algorithm SHA256).Hash.ToLower() }
  $listArg = ($pkgFiles | ForEach-Object { "'" + ($_ -replace "'", "'\''") + "'" }) -join ' '
  $remoteSums = (Remote "cd $AppDir && sha256sum $listArg").Trim()
  $mismatch = New-Object System.Collections.Generic.List[string]
  foreach ($line in ($remoteSums -split "`n")) {
    if ($line -match '^([0-9a-f]{64})\s+\*?(.+)$') {
      $h = $Matches[1]; $fn = $Matches[2].Trim()
      if (-not $localHashes.ContainsKey($fn)) { $mismatch.Add("$fn 不在部署包文件清单中") }
      elseif ($localHashes[$fn] -ne $h) { $mismatch.Add("$fn 线上 $h != 本地 $($localHashes[$fn])") }
    } elseif ($line -match 'sha256sum:') { $mismatch.Add($line) }
  }
  if ($mismatch.Count -gt 0) { Fail "线上文件与部署包不一致：`n$($mismatch -join "`n")" }
  Say "线上 $($pkgFiles.Count) 个文件哈希与部署包逐一一致（对应提交 $Sha）"
  $localAggregate = (($pkgFiles | Sort-Object | ForEach-Object { "$($localHashes[$_])  $_" }) -join "`n")
  $aggregateHash = [System.BitConverter]::ToString(
    [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($localAggregate))
  ).Replace('-', '').ToLower()
  Say "部署文件集集合哈希（按路径排序后逐行 sha256 再求和）$aggregateHash"

  # ---------- 依赖 + 重启 ----------
  $npmOut = Remote @"
set -e
cd $AppDir
runuser -u $AppUser -- env PATH="`$(dirname $NodePath):/usr/local/bin:/usr/bin:/bin" npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -n 10
$NodePath -e "const s=require('sharp'); console.log('sharp ok vips=' + s.versions.vips)"
"@
  $npmOut | ForEach-Object { Say "依赖：$_" }

  Remote "set -e; systemctl restart $Service; sleep 3; systemctl is-active $Service" | ForEach-Object { Say "服务：$_" }

  $after = ''
  $afterJson = $null
  for ($i = 0; $i -lt 20; $i++) {
    $raw = (Remote $countScript).Trim()
    $jsonLine = (@($raw -split "`n" | Where-Object { $_ -match '^\{.*\}$' }))[-1]
    $after = $jsonLine
    if ($jsonLine) {
      try { $afterJson = $jsonLine | ConvertFrom-Json } catch { $afterJson = $null }
      if ($afterJson -and [int]$afterJson.user_version -eq $Schema -and $afterJson.icons -ne $null -and [int]$afterJson.icons -gt 0) { break }
    }
    Start-Sleep -Seconds 3
  }
  Say "部署后计数：$after"
  if (-not $afterJson) { Fail '部署后无法读取计数（线上状态需人工确认）' }
  if ([int]$afterJson.user_version -ne $Schema) { Fail "部署后 schema 版本 $($afterJson.user_version) 不是 $Schema" }
  if ([int]$afterJson.icons -lt 1) { Fail "部署后资源图标表为空（icons=$($afterJson.icons)），旧图迁移未完成" }
  foreach ($key in @('resources', 'websites', 'software', 'admins', 'submissions')) {
    if ([int]$afterJson.$key -ne [int]$beforeJson.$key) {
      Fail "部署后 $key 计数变化：$($beforeJson.$key) → $($afterJson.$key)"
    }
  }
  Say "部署后计数与部署前一致（资源 $($afterJson.resources) / 网站 $($afterJson.websites) / 软件 $($afterJson.software) / 管理员 $($afterJson.admins) / 投稿 $($afterJson.submissions)），schema v$Schema，图标 $($afterJson.icons) 条、原有 $($afterJson.originals) 条"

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
runuser -u $AppUser -- $NodePath --no-warnings --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('$DataDir/shiyong.db', { readOnly: true });
const row = db.prepare(\"SELECT i.file_name f FROM resource_icons i JOIN resources r ON r.id = i.resource_id WHERE r.deleted_at IS NULL AND r.status = 'published' LIMIT 1\").get();
console.log(row ? row.f : '');
db.close();
"
"@).Trim()
  $iconFile = (@($iconFile -split "`n" | Where-Object { $_ -match '^[0-9a-f]{32}\.[a-z0-9]+$' }))[-1]
  if ($iconFile) {
    try {
      $r2 = Invoke-WebRequest -Uri "$Domain/media/icons/$iconFile" -TimeoutSec 20 -UseBasicParsing
      Say "公网图标 /media/icons/$iconFile -> $($r2.StatusCode) $($r2.Headers['Content-Type']) cache=$($r2.Headers['Cache-Control'])"
    } catch { Say "公网图标请求失败：$($_.Exception.Message)" }
  } else {
    Say '公网图标：库里暂无可公开图标'
  }

  # ---------- 旧私有图标公开过滤与品牌图核对 ----------
  try {
    $mf = Invoke-WebRequest -Uri "$Domain/assets/icons/manifest.json" -TimeoutSec 20 -UseBasicParsing
    $mfJson = $mf.Content | ConvertFrom-Json
    $legacyNames = @($mfJson.icons.PSObject.Properties | ForEach-Object { $_.Name })
    Say "公网旧图标清单 -> $($mf.StatusCode)，privateIcons=$($mfJson.privateIcons)，条目 $($legacyNames.Count) 个"
    $realName = $legacyNames | Where-Object { $_ } | Select-Object -First 1
    if ($realName) {
      $realUrl = $mfJson.icons.$realName
      $r3 = Invoke-WebRequest -Uri "$Domain$realUrl" -TimeoutSec 20 -UseBasicParsing
      Say "公网旧图 $realName -> $realUrl $($r3.StatusCode) $($r3.Headers['Content-Type']) $($r3.RawContentLength) B"
    }
  } catch {
    Say "公网旧图标清单核对失败：$($_.Exception.Message)"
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
