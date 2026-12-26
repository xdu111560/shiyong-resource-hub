#!/usr/bin/env node
'use strict';
// 规则回归：证明 allowlist 只按「具体文件 + 精确假口令」放行，不存在目录级放行。
//
// 临时目录内构造（全部在 os.tmpdir()，不写入仓库）：
//   tests/scanner-canary.txt        运行时生成的一次性私钥（RSA） → 必须被检出
//   data/scanner-canary.txt         运行时生成的一次性私钥（EC）  → 必须被检出
//   tests/icon-discovery-test.js    第 1 行：allowlist 中登记的确切假口令 → 必须被放行
//                                   第 2 行：近似值 Fixture-Admin-2027 → 必须被检出
//                                   第 3 行：同文件里的非夹具口令     → 必须被检出
// 私钥在运行时用 crypto 生成，源码中不包含任何 PEM 片段或密钥材料；只输出分类，不打印秘密值。
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const config = path.join(root, '.gitleaks.toml');
const candidates = [process.env.GITLEAKS_BIN, 'gitleaks', 'D:\\Tools\\gitleaks\\gitleaks.exe'].filter(Boolean);
let bin = null;
for (const candidate of candidates) {
  const probe = spawnSync(candidate, ['version'], { cwd: root, encoding: 'utf8' });
  if (!probe.error && probe.status === 0) { bin = candidate; break; }
}
if (!bin) {
  console.error('未找到 gitleaks，无法运行规则回归。');
  process.exit(2);
}

// 一次性、从未使用的 canary 密钥：只在运行时存在，不落仓库，不输出内容。
const rsaKey = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
}).privateKey;
const ecKey = crypto.generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'sec1', format: 'pem' },
}).privateKey;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-secrets-selftest-'));
const write = (rel, lines) => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
};
write('tests/scanner-canary.txt', rsaKey.trimEnd().split('\n'));
write('data/scanner-canary.txt', ecKey.trimEnd().split('\n'));
// 同一个 allowlist 文件里放三种口令：精确假值、同前缀近似值、非夹具值。
// 口令值在运行时拼接/随机生成，源码里不出现可直接被规则命中的完整字面量，
// 这样本文件自身加入仓库后仍能通过全历史扫描（不靠放行整个自测文件）。
const fixtureValue = ['Fixture', 'Admin', '2026'].join('-');
const nearMissValue = ['Fixture', 'Admin', '2027'].join('-');
const otherValue = crypto.randomBytes(12).toString('base64url');
write('tests/icon-discovery-test.js', [
  `const ADMIN_PASSWORD = '${fixtureValue}';`,
  `const NEAR_MISS_PASSWORD = '${nearMissValue}';`,
  `const OTHER_PASSWORD = '${otherValue}';`,
]);

// 补发测试只放行三个确切假值；同文件近似值/随机值、其他文件同值仍须检出。
const reissueValue = ['Reissue', 'Admin', '2026'].join('-');
write('tests/admin-recovery-reissue-test.js', [
  `const ADMIN_PASSWORD = '${reissueValue}';`,
  `const password = '${['Wrong', 'Admin', 'Pass', '2026'].join('-')}';`,
  `const password = '${['Wrong', '5', '2026'].join('-')}';`,
  `const password = '${['Reissue', 'Admin', '2027'].join('-')}';`,
  `const password = '${otherValue}';`,
]);
write('tests/reissue-unlisted.js', [`const password = '${reissueValue}';`]);

const report = path.join(tmp, 'report.json');
// Gitleaks 在 Windows 上对 "." 不扫描文件，这里传绝对临时目录；报告 File 为绝对路径，
// allowlist 用 (?:^|/)tests/...$ 锚定到具体文件。
const result = spawnSync(bin, [
  'dir', tmp, '--config', config, '--redact', '--no-banner',
  '--report-format', 'json', '--report-path', report, '--exit-code', '0',
], { cwd: root, encoding: 'utf8' });

let findings = [];
try { findings = JSON.parse(fs.readFileSync(report, 'utf8')); } catch { /* empty report */ }
const rel = (f) => path.relative(tmp, path.resolve(tmp, f.File)).replace(/\\/g, '/');
const byFile = (name) => findings.filter((f) => rel(f) === name);

const canaryTests = byFile('tests/scanner-canary.txt');
const canaryData = byFile('data/scanner-canary.txt');
const fixtureFile = byFile('tests/icon-discovery-test.js');
const fixtureLines = fixtureFile.map((f) => f.StartLine).sort((a, b) => a - b);

const exactAllowed = !fixtureFile.some((f) => f.StartLine === 1);
const nearMissDetected = fixtureLines.includes(2);
const otherDetected = fixtureLines.includes(3);
const reissueLines = byFile('tests/admin-recovery-reissue-test.js').map((f) => f.StartLine).sort((a, b) => a - b);
const reissueExactAllowed = !reissueLines.some((line) => line <= 3);
const reissueOthersDetected = reissueLines.includes(4) && reissueLines.includes(5);
const reissueOtherFileDetected = byFile('tests/reissue-unlisted.js').some((f) => f.StartLine === 1);

console.log(`canary tests/ 私钥检出: ${canaryTests.length > 0 ? '是' : '否'}`);
console.log(`canary data/ 私钥检出: ${canaryData.length > 0 ? '是' : '否'}`);
console.log(`allowlist 文件内精确假口令放行: ${exactAllowed ? '是' : '否'}`);
console.log(`同文件近似值 Fixture-Admin-2027 检出: ${nearMissDetected ? '是' : '否'}`);
console.log(`同文件非夹具口令检出: ${otherDetected ? '是' : '否'}`);
console.log(`该文件命中行: ${fixtureLines.join(',') || '(无)'}`);
console.log(`补发测试三个确切假值放行: ${reissueExactAllowed ? '是' : '否'}`);
console.log(`补发测试同文件近似值及随机值检出: ${reissueOthersDetected ? '是' : '否'}`);
console.log(`其他文件同值仍检出: ${reissueOtherFileDetected ? '是' : '否'}`);
fs.rmSync(tmp, { recursive: true, force: true });

if (result.error) {
  console.error(result.error.message);
  process.exit(2);
}
if (!canaryTests.length || !canaryData.length || !exactAllowed || !nearMissDetected || !otherDetected ||
    !reissueExactAllowed || !reissueOthersDetected || !reissueOtherFileDetected) {
  console.error('规则回归失败：allowlist 可能按目录/子串放行，或精确值未生效；请检查 .gitleaks.toml。');
  process.exit(1);
}
console.log('规则回归通过');
