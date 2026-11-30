// 运行时探针：在隔离空库实例上验证公开 HTTP 没有管理员创建/重置入口。
// 用法：在仓库根目录执行 node scripts/r6-public-probe.js（不需要生产数据）。
// 退出码：0 = 全部符合预期；1 = 有不符合预期的状态码或空库被创建了管理员。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const ROOT = process.cwd();
const TMP = path.join(ROOT, 'tests', '.tmp-r6-probe');
const failures = [];

function expect(label, actual, expected) {
  const ok = actual === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} -> ${actual}${ok ? '' : `（期望 ${expected}）`}`);
  if (!ok) failures.push(label);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(base) {
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(TMP, 'data'), { recursive: true });
  fs.mkdirSync(path.join(TMP, 'uploads'), { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: path.join(TMP, 'data'),
      UPLOADS_DIR: path.join(TMP, 'uploads'),
      LOG_REQUESTS: '0',
    }),
    stdio: 'ignore',
  });
  try {
    if (!(await waitFor(base))) throw new Error('server not ready');
    const session = await fetch(`${base}/api/admin/session`);
    const cookie = (session.headers.getSetCookie() || []).map((c) => c.split(';')[0]).join('; ');
    const csrf = /csrf=([^;]+)/.exec(cookie) || [];
    const csrfHeader = csrf[1] ? decodeURIComponent(csrf[1]) : 'none';
    const probes = [
      ['POST', '/api/admin/init'],
      ['POST', '/api/admin/setup'],
      ['POST', '/api/admin/register'],
      ['POST', '/api/admin/reset-password'],
      ['POST', '/api/admin/users'],
    ];
    for (const [method, endpoint] of probes) {
      const res = await fetch(`${base}${endpoint}`, {
        method,
        headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfHeader },
        body: JSON.stringify({ username: 'attacker', password: 'Attacker-2026' }),
      });
      expect(`${method} ${endpoint}`, res.status, 401);
    }
    for (const endpoint of ['/scripts/init-admin.js', '/server/config.js', '/data/shiyong.db']) {
      const res = await fetch(`${base}${endpoint}`, { headers: { cookie } });
      expect(`GET ${endpoint}`, res.status, 404);
    }
    for (const password of ['admin', 'Test-Admin-2026']) {
      const res = await fetch(`${base}/api/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfHeader },
        body: JSON.stringify({ username: 'admin', password }),
      });
      expect(`默认口令登录「${password}」`, res.status, 401);
    }
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(TMP, 'data', 'shiyong.db'));
    expect('空库 admins 行数', db.prepare('SELECT COUNT(*) n FROM admins').get().n, 0);
    db.close();
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 3000).unref();
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (failures.length) {
    console.error(`\n${failures.length} 项不符合预期`);
    process.exitCode = 1;
  } else {
    console.log('\n全部符合预期');
  }
})();
