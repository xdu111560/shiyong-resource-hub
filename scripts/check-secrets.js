#!/usr/bin/env node
'use strict';
// 可复现的全历史秘密扫描：本地与 CI 使用同一份 .gitleaks.toml。
// 用法：npm run check:secrets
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

const args = ['git', '.', '--config', '.gitleaks.toml', '--redact', '--no-banner'];
const result = spawnSync(bin, args, { cwd: root, stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(2);
}
process.exit(result.status === null ? 2 : result.status);