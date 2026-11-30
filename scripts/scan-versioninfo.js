'use strict';
/**
 * 只读扫描源安装包的静态 VersionInfo（不执行任何安装包）。
 * 结果写 content/version-info.json，供 build-app-mapping.js 校验版本来源。
 *
 * 用法：node scripts/scan-versioninfo.js [--source <目录>]
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const manifestPath = path.join(ROOT, 'content', 'source-manifest.json');
const outPath = path.join(ROOT, 'content', 'version-info.json');

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const sourceDir = path.resolve(argValue('source', manifest.sourceDir));

const script = `
$dir = $env:SCAN_DIR
$rows = @()
Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Extension -in '.exe','.msi' } | ForEach-Object {
  $v = $_.VersionInfo
  $rows += [pscustomobject]@{
    name = $_.Name
    ext = $_.Extension.ToLower()
    fileVersion = $v.FileVersion
    productVersion = $v.ProductVersion
    productName = $v.ProductName
    companyName = $v.CompanyName
  }
}
$rows | ConvertTo-Json -Depth 4 -Compress
`;

const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
  encoding: 'utf8',
  maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, SCAN_DIR: sourceDir },
});
const rows = JSON.parse(raw.trim());
const list = Array.isArray(rows) ? rows : [rows];

const files = manifest.files.map((file) => {
  const match = list.find((row) => row.name === file.name);
  return {
    name: file.name,
    ext: file.ext,
    fileVersion: (match && match.fileVersion ? String(match.fileVersion) : '').trim(),
    productVersion: (match && match.productVersion ? String(match.productVersion) : '').trim(),
    productName: (match && match.productName ? String(match.productName) : '').trim(),
    companyName: (match && match.companyName ? String(match.companyName) : '').trim(),
  };
});

const payload = {
  generatedAt: new Date().toISOString(),
  sourceDir,
  note: '静态 VersionInfo（只读），不执行安装包；MSI 无 VersionInfo 时字段为空，版本以文件名或研究结果为准。',
  files,
};
fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

const withVersion = files.filter((file) => file.productVersion || file.fileVersion).length;
console.log(`已读取 ${files.length} 个安装包的 VersionInfo（${withVersion} 个带版本资源）→ content/version-info.json`);
for (const file of files) {
  if (!file.productVersion && !file.fileVersion) continue;
  console.log(`  ${file.name}  FileVersion=${file.fileVersion || '—'}  ProductVersion=${file.productVersion || '—'}`);
}
