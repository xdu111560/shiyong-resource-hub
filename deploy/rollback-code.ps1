# Prepare a separate checkout of a previously pushed commit; never replace production data.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-f]{40}$')][string]$Sha,
 [string]$SshHost=$env:SHIYONG_SSH_HOST,
 [string]$NodePath=$env:SHIYONG_NODE,
 [string]$DataDir=$env:SHIYONG_DATA_DIR,
 [switch]$Apply
)
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
if (-not $SshHost) { throw 'Set -SshHost or SHIYONG_SSH_HOST to the SSH alias/host of the server' }
if (-not $DataDir) { throw 'Set -DataDir or SHIYONG_DATA_DIR to the production data directory' }
if (-not $NodePath) { throw 'Set -NodePath or SHIYONG_NODE to the production node binary' }
if ($SshHost -notmatch '^[a-zA-Z0-9_.-]+$') { throw 'Invalid SSH alias' }
Push-Location $repo
try {
 & git merge-base --is-ancestor $Sha origin/main
 if ($LASTEXITCODE -ne 0) { throw 'Only a commit already on origin/main may be selected' }
 $source=(& git show "${Sha}:server/db.js") -join "`n"
 if ($source -notmatch 'const SCHEMA_VERSION = (\d+);') { throw 'Cannot establish target schema' }
 $schema=[int]$Matches[1]
 # No environment file is printed, and no database write is executed.
 $current=(& ssh -o BatchMode=yes $SshHost "$NodePath --no-warnings -e 'const {DatabaseSync}=require(\"node:sqlite\"); const d=new DatabaseSync(\"$DataDir/shiyong.db\",{readOnly:true}); console.log(d.prepare(\"PRAGMA user_version\").get().user_version); d.close();'").Trim()
 if ($LASTEXITCODE -ne 0 -or $current -ne "$schema") { throw 'Schema differs; code-only rollback is unsafe. Review a migration plan separately.' }
 $worktree=Join-Path $repo "tmp/rollback-$Sha"
 if (Test-Path -LiteralPath $worktree) { throw 'Prepared checkout already exists; inspect it instead of overwriting' }
 & git worktree add --detach $worktree $Sha
 if ($LASTEXITCODE -ne 0) { throw 'Cannot prepare checkout' }
 $actual=(& git -C $worktree rev-parse HEAD).Trim()
 if ($actual -ne $Sha) { throw 'Prepared commit mismatch' }
 Write-Output "PREPARED=$actual; schema=$schema; production data unchanged"
 if ($Apply) {
   & pwsh -NoProfile -File (Join-Path $worktree 'deploy/deploy-icon-management.ps1') -Sha $Sha -UseSshConfig -SshHost $SshHost
   if ($LASTEXITCODE -ne 0) { throw 'Deployment failed; inspect the deployment evidence' }
 } else { Write-Output 'Preparation only. To publish the prepared commit, use the existing exact-SHA deployment script from this checkout.' }
} finally { Pop-Location }
