#!/usr/bin/env node
'use strict';
// 可复现的全历史秘密扫描：本地与 CI 使用同一份 .gitleaks.toml。
// 用法：
//   npm run check:secrets                 # 扫描所有 refs 的完整历史（显式 --log-opts=--all）
//   npm run check:secrets -- --dir <out>  # 扫描已跟踪文件的临时导出目录（当前快照）
// 需要 Gitleaks v8（https://github.com/gitleaks/gitleaks/releases）；可用 GITLEAKS_BIN 指定路径。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const config = path.join(root, '.gitleaks.toml');
if (!fs.existsSync(config)) {
  console.error(`缺少 ${config}`);
  process.exit(2);
}

// 当前快照扫描必须针对已跟踪文件的临时导出目录；工作区里的 data/backups/tmp 是未跟踪运行时数据。
const dirIndex = process.argv.indexOf('--dir');
const dirTarget = dirIndex > -1 ? process.argv[dirIndex + 1] : null;
if (dirIndex > -1 && !dirTarget) {
  console.error('--dir 需要一个已导出的快照目录');
  process.exit(2);
}

const candidates = [process.env.GITLEAKS_BIN, 'gitleaks', 'D:\\Tools\\gitleaks\\gitleaks.exe'].filter(Boolean);
let bin = null;
for (const candidate of candidates) {
  const probe = spawnSync(candidate, ['version'], { cwd: root, encoding: 'utf8' });
  if (!probe.error && probe.status === 0) { bin = candidate; break; }
}
if (!bin) {
  console.error('未找到 gitleaks。安装 v8 后重试，或用 GITLEAKS_BIN 指向可执行文件。');
  process.exit(2);
}

// 快照扫描用绝对目录：Gitleaks 在 Windows 上对 "." 不扫描任何文件；
// 报告中的 File 因此是绝对路径，.gitleaks.toml 的路径锚定写成 (?:^|/)<相对路径>$，
// 仍然精确到「哪个文件」，不会按目录整体放行。
const args = dirTarget
  ? ['dir', path.resolve(dirTarget), '--config', config, '--redact', '--no-banner', '--exit-code', '1']
  : ['git', '.', '--config', config, '--redact', '--no-banner', '--log-opts=--all', '--exit-code', '1'];
const result = spawnSync(bin, args, { cwd: root, stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(2);
}
process.exit(result.status === null ? 2 : result.status);
