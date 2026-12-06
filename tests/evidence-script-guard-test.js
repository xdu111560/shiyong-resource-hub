'use strict';
// 回归：会写入测试数据的浏览器证据脚本必须拒绝远程 --base，且在任何网络动作前立即失败。
// 远程地址用 RFC 2606 保留域名 example.com，不会向真实服务发请求。
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const scripts = ['scripts/ui-icon-flow-evidence.js', 'scripts/visitor-flow-evidence.js'];

for (const rel of scripts) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(root, rel), '--base', 'http://example.com'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
  });
  const elapsed = Date.now() - started;
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.strictEqual(result.status, 2, `${rel} 对远程 --base 应以退出码 2 拒绝，实际 ${result.status}: ${output.slice(0, 200)}`);
  assert.ok(/只允许本机回环地址/.test(output), `${rel} 应给出回环限制说明`);
  assert.ok(!/DevTools listening|chrome\.exe|启动 Chrome/i.test(output), `${rel} 不应在拒绝前启动浏览器`);
  assert.ok(elapsed < 10000, `${rel} 应 fail-fast，实际耗时 ${elapsed}ms`);
  assert.ok(!result.error, `${rel} 不应超时或被信号终止: ${result.error && result.error.message}`);
  console.log(`PASS ${rel} 拒绝远程 base（exit 2，fail-fast，未启动浏览器）`);
}

// 明确区分：required-field-check 的默认密码为空，不属于「非空默认测试密码」风险项。
const requiredField = require('node:fs').readFileSync(path.join(root, 'scripts/required-field-check.js'), 'utf8');
assert.match(requiredField, /REQ_FIELD_ADMIN_PASSWORD/, 'required-field-check 应允许显式注入密码');
assert.ok(!/password\s*:\s*['"][^'"]+['"]/i.test(requiredField.split('\n').slice(0, 20).join('\n')), 'required-field-check 不应带非空默认密码');
console.log('PASS required-field-check 无默认密码（不属于误报范围）');
